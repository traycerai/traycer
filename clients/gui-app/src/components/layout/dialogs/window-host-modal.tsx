import { type ReactNode } from "react";
import {
  type ClientCompatibilityRequirement,
  hostReleaseChannelAllowsRcRecovery,
} from "@traycer/protocol/framework/index";
import { isValidHostVersion } from "@traycer/protocol/host/version-order";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  useHostStartFailure,
  reopenHostStart,
} from "@/stores/host/host-start-failure";
import { HostUpdateRequiredAction } from "@/components/settings/host-scope/host-update-required-action";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturn } from "@/components/ui/overlay-focus-return";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { PreviousAccountRemoval } from "@/components/host/previous-account";
import { HostSignInAgainButton } from "@/components/host/host-sign-in-again";
import { HostBootCard } from "@/components/centered-card";
import { BELOW_APP_HEADER_TOP_CLASS } from "@/components/layout/header/app-header-height";
import {
  ClientUpdateAction,
  ClientUpdateRequiredAction,
} from "@/components/host/client-update-required-action";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { getClientAppVersion } from "@/lib/app-version";
import { isWebApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { usePressStartActivation } from "@/lib/host/press-start-activation";
import { doorCoverCopy } from "@/lib/host/door-cover-copy";
import {
  hostUpdateSkew,
  isDoorStateCoverVariant,
  type DoorStateCoverVariant,
  type WindowNarrationCause,
  type WindowNarrationVariant,
} from "@/lib/host/window-narration";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  hostIsNotBehindClient,
  REMOTE_HOST_UPDATE_DESCRIPTION,
} from "@/lib/host/version-skew-copy";

/**
 * The window narrator covers startup, an unavailable fleet and blocking
 * states that need a person's attention. Switches, degraded probes and a
 * single outage while another host works belong to the surface chip,
 * tile banner and toast respectively.
 *
 * TWO PRESENTATIONS, one narrator. A start in progress draws neither. A state
 * that needs an answer before the window has ever had a ready host, and the ∅
 * verdict at any time, is {@link WindowHostStartupCard}: a centered card with
 * NO overlay, NO pointer trap and NO focus trap, so toasts stay live and an
 * editor underneath keeps its focus. After that a door cover renders as
 * {@link WindowHostModal}, the blocking dialog.
 *
 * Presentation only, and deliberately so - every decision (visible at all,
 * which presentation, which variant, which recovery is even offered) is made
 * above and handed down as props, so the precedence rules are pinned against
 * the pure derivation rather than through rendered DOM.
 *
 * DISMISSAL IS NOT AN INPUT, in any presentation. Visibility is derived
 * from the authority, so a recovery closes this by re-derivation. The dialog
 * additionally suppresses escape/outside-click because a dead app behind it
 * has nothing to offer; the card needs no such suppression - it has no
 * overlay, and the gate behind it is already inert.
 */
export interface WindowHostModalProps {
  readonly onSwitchAccount?: () => void;
  /** The computer the app runs on refused this account (`useOffersSignInAgain`). */
  readonly offersSignInAgain: boolean;
  readonly registeringComputer?: boolean;
  readonly cause: WindowNarrationCause;
  readonly variant: WindowNarrationVariant;
  /**
   * The failed attempt's diagnostics, or `null` when this state has none to
   * draw. Decided by the host (`buildFailureBody`): they are drawn only when
   * the failure is this machine's.
   */
  readonly failureBody: ReactNode | null;
  readonly onRetry: (() => void) | null;
  readonly retryPending: boolean;
  readonly onOpenSettings: () => void;
  /**
   * Whether anything has failed yet. `Report issue` is the affordance that
   * turns a false impression of breakage into real support load, so it renders
   * only once there is a failure for a report to describe.
   *
   * Decided above, like every other action on this surface - see the component
   * doc. A component that re-derived "has something failed" from `cause` would
   * be a second decider, and it would miss the slow arm entirely.
   */
  readonly showReportIssue: boolean;
  /**
   * How much weight `Open settings` carries. Never whether it renders: it is
   * unconditional in every variant and must stay so - it is the escape hatch
   * for a host that cannot start, and a user who reaches this modal with no
   * host has no other route to Settings.
   *
   * A row of equal-weight buttons is itself the "something is wrong, pick one"
   * signal, so on a start that has not failed this is the quiet form.
   */
  readonly settingsEmphasis: "button" | "link";
}

function windowTitleClass(
  variant: WindowNarrationVariant,
  copy: WindowHostModalCopy,
): string {
  return cn(
    "font-heading text-lg leading-none font-medium",
    variant.kind === "update-host" &&
      variant.detail.code === "older-host" &&
      copy.stopped === undefined &&
      "wrap-anywhere",
  );
}

export function WindowHostModal(props: WindowHostModalProps): ReactNode {
  const copy = useWindowHostCopy(props);
  const surfaceRef = useDialogSurfaceRef<HTMLDivElement>(null);
  // Re-derivation opens and closes this, never a trigger. A blip of the
  // verdict at launch lies over a composer that already holds focus, and a
  // modal Radix dialog gives focus back only to its trigger.
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturn(surfaceRef, undefined);
  const body = previousAccountCover(props, "end") ?? (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        data-testid="window-host-modal-title"
        className={windowTitleClass(props.variant, copy)}
      >
        {props.registeringComputer ? (
          <AgentSpinningDots
            className="mr-2"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {copy.title}
      </DialogPrimitive.Title>
      {copy.description === null ? null : (
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="window-host-modal-description"
        >
          {copy.description}
        </p>
      )}
      <WindowHostModalBody {...props} stopped={copy.stopped} />
      <NarrationActions {...props} copy={copy} align="end" />
    </>
  );
  return (
    <DialogPrimitive.Root open modal>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="dialog-overlay"
          data-testid="window-host-modal-overlay"
          className="fixed inset-0 isolate z-60 bg-black/40 transition-opacity duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0"
        >
          <BackdropDimSource strength="40" />
        </DialogPrimitive.Overlay>
        <DialogPrimitive.Content
          ref={focusReturnRef}
          data-slot="dialog-content"
          data-testid="window-host-modal"
          data-variant={props.variant.kind}
          data-cause={props.cause}
          aria-describedby={undefined}
          // Every dismissal path is suppressed: see the component doc. The app
          // behind this modal has no host, so "let me close it" is an offer to
          // click on surfaces that cannot answer.
          onEscapeKeyDown={(event) => {
            event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            event.preventDefault();
          }}
          onInteractOutside={(event) => {
            event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            if (!props.registeringComputer) return;
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement)
              event.currentTarget.focus();
          }}
          onCloseAutoFocus={returnFocusOnClose}
          // `top-safe-center-y` / `left-safe-center-x`, not the halfway
          // marks: a fixed surface escapes `#root`'s safe-area reservation,
          // and the raw centre lines run through the reserved strips (the
          // same rule `dialog.tsx` and the migration modal follow). The width
          // clamp carries `--safe-area-width` for the same reason.
          className="fixed top-safe-center-y left-safe-center-x z-60 flex max-h-[85svh] w-[min(92vw,32rem,var(--safe-area-width))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-xl bg-background p-6 text-foreground ring-1 ring-foreground/10 shadow-2xl outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {body}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The narration as a titled card in the gate's frame, drawn through
 * `HostBootCard` like the gate's own terminal cards.
 *
 * Its layer starts below the header so its `p-6` box is the gate frame's box,
 * and it is a flex row rather than a grid so `HostBootCard`'s percentage
 * `max-height` has a definite height to resolve against. `pointer-events-none`
 * keeps the app underneath live; the card re-enables itself.
 */
export function WindowHostStartupCard(props: WindowHostModalProps): ReactNode {
  const copy = useWindowHostCopy(props);
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex items-center justify-center p-6",
        BELOW_APP_HEADER_TOP_CLASS,
      )}
      data-testid="window-host-startup-layer"
    >
      <HostBootCard
        testId="window-host-startup-card"
        dataset={{
          "data-variant": props.variant.kind,
          "data-cause": props.cause,
        }}
        viewportCapped
      >
        {previousAccountCover(props, "center") ?? (
          <>
            <div className="flex flex-col gap-2">
              <h2
                data-testid="window-host-startup-card-title"
                className={windowTitleClass(props.variant, copy)}
              >
                {copy.title}
              </h2>
              {copy.description === null ? null : (
                <p
                  className="text-ui-sm text-muted-foreground"
                  data-testid="window-host-startup-card-description"
                >
                  {copy.description}
                </p>
              )}
            </div>
            <WindowHostModalBody {...props} stopped={copy.stopped} />
            <NarrationActions {...props} copy={copy} align="center" />
          </>
        )}
      </HostBootCard>
    </div>
  );
}

function canRetrySignIn(props: WindowHostModalProps): boolean {
  return props.offersSignInAgain && !props.registeringComputer;
}

function previousAccountCover(
  props: WindowHostModalProps,
  align: "center" | "end",
): ReactNode {
  const { variant, onSwitchAccount: onSignOut } = props;
  return variant.kind === "previous-account" ? (
    <PreviousAccountRemoval
      key={variant.hostId}
      {...variant}
      presentation={{ kind: "window", align, onSignOut }}
    />
  ) : null;
}

/**
 * The one action row, shared by both presentations so they cannot drift
 * apart about which recovery a state offers. Every "should this render"
 * decision stays above (see the module doc) - this only draws what it is
 * handed.
 */
function NarrationActions(
  props: WindowHostModalProps & {
    readonly copy: WindowHostModalCopy;
    /**
     * `center` for the startup card, whose whole column is centred; `end` for
     * the dialog, which keeps the conventional right-aligned footer under its
     * left-aligned title and description. The row must follow the surface it
     * sits in.
     */
    readonly align: "center" | "end";
  },
): ReactNode {
  const localId = useReactiveLocalHostId();
  const settingsActivation = usePressStartActivation(props.onOpenSettings);
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        props.align === "center" ? "justify-center" : "justify-end",
        // Let the update controls wrap with Open settings in this row.
        // The same controls keep their own column in Settings.
        props.variant.kind === "update-host" &&
          "[&_[data-host-update-group]]:contents [&_[role=status]]:order-first [&_[role=status]]:basis-full [&_[role=alert]]:order-last [&_[role=alert]]:basis-full",
      )}
    >
      {/* The app updater IS the remedy here, and it is unconditional: this
          variant only exists because the host stated, in structured terms,
          that this app is the outdated leg. There is deliberately no
          `Update host` beside it - see `ClientUpdateRequiredAction`. */}
      {props.variant.kind === "update-client" ? (
        <ClientUpdateRequiredAction requirement={props.variant.requirement} />
      ) : null}
      {/* Traycer cloud names no generation, so any newer build is the remedy. */}
      {props.variant.kind === "update-client-for-pool" ? (
        <ClientUpdateAction />
      ) : null}
      {props.variant.kind === "update-host" ? (
        <WindowHostUpdateAction
          variant={props.variant}
          stopped={props.copy.stopped}
        />
      ) : null}
      {canRetrySignIn(props) ? (
        <HostSignInAgainButton computerId={localId} />
      ) : null}
      {(props.variant.kind === "team-membership-required" ||
        props.offersSignInAgain) &&
      props.onSwitchAccount !== undefined ? (
        <Button
          type="button"
          size="sm"
          variant={props.offersSignInAgain ? "outline" : "default"}
          onClick={props.onSwitchAccount}
        >
          Switch account
        </Button>
      ) : null}
      {props.onRetry === null ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.retryPending}
          onClick={props.onRetry}
          data-testid="window-host-modal-retry"
        >
          <span className="inline-flex items-center gap-1.5">
            <span>Retry</span>
            {props.retryPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="window-host-modal-retry-spinner"
                variant={undefined}
              />
            ) : null}
          </span>
        </Button>
      )}
      {/* Settings is reachable from here on purpose, and the route
          bypasses the readiness gate - the shell page edits host
          config without a running host, so this is the escape hatch
          for a host that cannot start. Gating it behind the failure
          it exists to fix is the lockout this whole surface prevents.

          It activates on PRESS (`usePressStartActivation`), unlike its
          neighbours in this row, and the asymmetry is deliberate: this card
          can be replaced by the next boot surface between a press and its
          release, which produces no click at all. Retry / Update host are
          MUTATIONS and keep click semantics, so a press the user drags away
          from does not fire them. */}
      <Button
        type="button"
        size="sm"
        variant={props.settingsEmphasis === "button" ? "outline" : "link"}
        {...settingsActivation}
        data-testid="window-host-modal-open-settings"
        data-emphasis={props.settingsEmphasis}
      >
        Open settings
      </Button>
      {props.showReportIssue && props.copy.report !== null ? (
        <ReportIssueAction
          context={createReportIssueContext({
            title: props.copy.report.title,
            message: props.copy.report.message,
            code: props.copy.report.code,
            source: "Host connection",
          })}
          presentation="text"
          className={undefined}
        />
      ) : null}
    </div>
  );
}

function WindowHostUpdateAction({
  variant,
  stopped,
}: {
  readonly variant: Extract<
    WindowNarrationVariant,
    { readonly kind: "update-host" }
  >;
  readonly stopped: StoppedHost | undefined;
}) {
  if (!stopped?.canStart)
    return (
      <HostUpdateRequiredAction
        hostId={variant.hostId}
        detail={variant.detail}
        testId="window-host-modal-update-host"
      />
    );
  return (
    <Button
      type="button"
      size="sm"
      disabled={stopped.checking}
      onClick={() => reopenHostStart(variant.hostId)}
    >
      {stopped.checking ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Start host
    </Button>
  );
}

function WindowHostModalBody(props: {
  readonly stopped: StoppedHost | undefined;
  readonly variant: WindowNarrationVariant;
  readonly failureBody: ReactNode | null;
}): ReactNode {
  if (props.stopped) {
    const { installedVersion, lastVersion } = props.stopped;
    return (
      <div className="flex flex-col gap-1 text-ui-sm">
        <span>
          {installedVersion && isValidHostVersion(installedVersion)
            ? `Version ${installedVersion} is installed.`
            : "Installed version unknown."}
        </span>
        {lastVersion ? (
          <span className="text-muted-foreground">
            Last reported version: {lastVersion}
          </span>
        ) : null}
      </div>
    );
  }
  if (props.variant.kind === "update-host") {
    return <IncompatibleDetail variant={props.variant} />;
  }
  if (props.variant.kind === "update-client") {
    return <ClientCompatibilityDetail variant={props.variant} />;
  }
  if (props.variant.kind === "unrecognised-refusal") {
    return <RefusalDetail code={props.variant.code} />;
  }
  return props.failureBody;
}

/**
 * The incompatibility, in the structured terms the lease carried it in.
 *
 * The versions are printed rather than folded into the sentence: "host 1.1.4,
 * this app needs 1.2.0 or newer" is a fact someone can act on or report,
 * where a reason code glued onto a sentence is noise.
 */
function IncompatibleDetail(props: {
  readonly variant: Extract<
    WindowNarrationVariant,
    { readonly kind: "update-host" }
  >;
}): ReactNode {
  const { detail } = props.variant;
  const showReason = detail.code !== "older-host";
  if (
    !showReason &&
    detail.hostVersion === null &&
    detail.minSupportedVersion === null
  )
    return null;
  return (
    <div
      // align-ok: a labelled version list inside its own fill - the labels
      // line up only if the block keeps one left edge. `w-full` so the block
      // spans the card like the attempt panel does on the settled faces,
      // rather than shrink-wrapping in the centred column.
      className="flex w-full flex-col gap-1 rounded-md bg-foreground/8 px-3 py-2 text-left text-ui-xs text-muted-foreground"
      data-testid="window-host-modal-incompatible-detail"
    >
      {detail.hostVersion === null ? null : (
        <span>Host version: {detail.hostVersion}</span>
      )}
      {detail.minSupportedVersion === null ? null : (
        <span>Minimum supported: {detail.minSupportedVersion}</span>
      )}
      {showReason ? (
        <span className="break-words">Reason: {detail.code}</span>
      ) : null}
    </div>
  );
}

function RefusalDetail(props: { readonly code: string }): ReactNode {
  return (
    <div
      // align-ok: the same block as `IncompatibleDetail` above.
      className="flex w-full flex-col gap-1 rounded-md bg-foreground/8 px-3 py-2 text-left text-ui-xs text-muted-foreground"
      data-testid="window-host-modal-refusal-detail"
    >
      <span className="break-words">Reason: {props.code}</span>
    </div>
  );
}

/**
 * The host's own structured requirement, printed as facts rather than folded
 * into the sentence above it.
 *
 * The epoch numbers are HERE and not in the headline, deliberately: a user
 * acts on an application update, not on an internal protocol generation. They
 * belong in the block someone screenshots for support, where "needs generation
 * 2, this app declares 1" is exactly what triage needs.
 *
 * `observedClientAppVersion` is the HOST's normalized view of what this app
 * reported, not `getClientAppVersion()`. That is the point of printing it: if
 * the two disagree, the bug is in what this build sends, and reading the local
 * value here would hide precisely that.
 */
function ClientCompatibilityDetail(props: {
  readonly variant: Extract<
    WindowNarrationVariant,
    { readonly kind: "update-client" }
  >;
}): ReactNode {
  const { requirement } = props.variant;
  return (
    <div
      // align-ok: a labelled list whose labels only line up on one left edge,
      // same as `IncompatibleDetail` above.
      className="flex w-full flex-col gap-1 rounded-md bg-foreground/8 px-3 py-2 text-left text-ui-xs text-muted-foreground"
      data-testid="window-host-modal-client-compatibility-detail"
    >
      <span>
        This app: {requirement.observedClientAppVersion ?? "unknown version"}
      </span>
      <span>
        Compatibility generation: host needs{" "}
        {requirement.minimumCompatibilityEpoch}, this app declares{" "}
        {requirement.observedCompatibilityEpoch ?? "none"}
      </span>
    </div>
  );
}

interface StoppedHost {
  readonly installedVersion: string | null;
  readonly lastVersion: string | null;
  readonly canStart: boolean;
  readonly checking: boolean;
}

// A stale incompatible handshake can outlive installation. Prefer the local
// observation until Desktop publishes a live host again.
function useWindowHostCopy({
  variant,
  cause,
  offersSignInAgain,
  registeringComputer,
}: WindowHostModalProps): WindowHostModalCopy {
  const localHostId = useReactiveLocalHostId();
  const olderHost = useHostDirectoryEntry(
    variant.kind === "update-host" && variant.detail.code === "older-host"
      ? variant.hostId
      : null,
  );
  const failure = useHostStartFailure();
  if (
    variant.kind === "update-host" &&
    variant.hostId === localHostId &&
    failure?.hostId === localHostId &&
    failure.mode !== "offer" &&
    failure.status.state === "stopped"
  ) {
    // A failed launch can predate the update. Only replace Update when the
    // installation itself meets this app's minimum host release line.
    const { installedVersion } = failure.status;
    const canStart = hostIsNotBehindClient({
      hostAppVersion: installedVersion,
      clientAppVersion: MINIMUM_HOST_VERSION,
    });
    return {
      title: "Traycer Host is stopped",
      description: canStart
        ? "Start the host on this Mac to reconnect to your tasks."
        : "Update the host on this Mac to reconnect to your tasks.",
      report: null,
      stopped: {
        installedVersion,
        canStart,
        lastVersion: failure.lastVersion ?? variant.detail.hostVersion,
        checking: failure.mode === "recheck",
      },
    };
  }
  if (registeringComputer)
    return {
      title: "Reconnecting to your computer.",
      description: null,
      report: null,
    };
  if (isDoorStateCoverVariant(variant)) {
    return { ...doorCoverCopy(variant, offersSignInAgain), report: null };
  }
  return modalCopy(
    variant,
    cause,
    localHostId,
    olderHost?.label.trim() ?? null,
  );
}

interface WindowHostModalCopy {
  readonly stopped?: StoppedHost;
  readonly title: string;
  /** `null` where the title and the action already say everything. */
  readonly description: string | null;
  readonly report: {
    readonly title: string;
    readonly message: string;
    readonly code: string;
  } | null;
}

/**
 * One wording per state, and the report family chosen with it.
 *
 * The report codes are distinct on purpose: collapsing "this app can't reach
 * any host" and "the versions disagree" into one title is what sends triage
 * after a network outage that is not happening.
 *
 * Older reports split HOST_NONE_DIALABLE and HOST_SELECTED_UNREACHABLE by
 * dialability. HOST_NONE_USABLE and HOST_COLD_START_FAILED distinguish the
 * cause instead. HOST_INCOMPATIBLE retains its meaning.
 */
function modalCopy(
  variant: Exclude<WindowNarrationVariant, DoorStateCoverVariant>,
  cause: WindowNarrationCause,
  localHostId: string | null,
  olderHostLabel: string | null,
): WindowHostModalCopy {
  if (variant.kind === "update-client") {
    return {
      title: "Update Traycer to continue",
      description: clientUpdateDescription(variant.requirement),
      report: {
        title: "Traycer app update required",
        message:
          "The host refused this app at its client-compatibility epoch gate.",
        code: "CLIENT_INCOMPATIBLE",
      },
    };
  }
  if (variant.kind === "update-client-for-pool") {
    return {
      title: "Update Traycer to continue",
      description: null,
      report: null,
    };
  }
  if (variant.kind === "update-host") {
    const skew = hostUpdateSkew(variant.detail, getClientAppVersion());
    if (skew.direction === "client-outdated") {
      return {
        title: skew.title,
        description: `${skew.action} to continue. Your agents and history are untouched.`,
        report: {
          title: "Traycer app update required",
          message: "The Traycer app requires an update.",
          code: "HOST_INCOMPATIBLE",
        },
      };
    }
    const olderHost = variant.detail.code === "older-host";
    const remoteComputer =
      olderHostLabel && olderHostLabel !== variant.hostId
        ? olderHostLabel
        : "that computer";
    const olderHostTitle =
      variant.hostId === localHostId
        ? "Update Traycer on this computer"
        : `Update Traycer on ${remoteComputer}`;
    return {
      title: olderHost ? olderHostTitle : skew.title,
      description:
        variant.hostId === localHostId
          ? "Traycer Host is running a version this app can't talk to. Update the host to continue - your agents and history are untouched."
          : REMOTE_HOST_UPDATE_DESCRIPTION,
      report: {
        title: "Host update required",
        message: "Traycer Host requires an update.",
        code: "HOST_INCOMPATIBLE",
      },
    };
  }
  if (variant.kind === "host-list-unavailable") {
    return {
      title: "Couldn't load your hosts",
      description:
        "Traycer couldn't get this account's list of hosts. It tries again every minute, or you can retry now.",
      report: {
        title: "Host list unavailable",
        message: "This account's host list could not be read.",
        code: "HOST_LIST_UNAVAILABLE",
      },
    };
  }
  if (cause === "cold-start" || cause === "local-record-stalled") {
    return {
      title: "Traycer Host didn't start",
      description: null,
      report: {
        title: "Traycer Host did not start",
        message: "Traycer Host did not become available at launch.",
        code: "HOST_COLD_START_FAILED",
      },
    };
  }
  return {
    title: "No host is available",
    description:
      "Traycer can't reach any of this account's hosts right now. It will connect again on its own as soon as one comes back.",
    report: {
      title: "No Traycer Host is reachable",
      message: "No host on this account could be reached.",
      code: "HOST_NONE_USABLE",
    },
  };
}

function clientUpdateDescription(
  requirement: ClientCompatibilityRequirement,
): string {
  if (isWebApp()) {
    return hostReleaseChannelAllowsRcRecovery(requirement.hostReleaseChannel)
      ? "This computer needs a newer preview of Traycer."
      : "This computer needs a newer version of Traycer. Reload the page to get it.";
  }
  const observedVersion = requirement.observedClientAppVersion;
  return observedVersion === null
    ? "This Traycer installation is too old to identify a compatible generation. Install the latest Traycer app."
    : `This host needs a newer Traycer generation. You are running ${observedVersion}; install the latest version.`;
}
