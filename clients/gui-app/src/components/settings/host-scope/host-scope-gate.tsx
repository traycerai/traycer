import {
  Activity,
  memo,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useAccountHostScope,
  usePersonalHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostScopeNeedsUpdate,
  isHostScopeUsable,
  unreachableNoticeTitle,
  vanishedNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import { HOST_UPDATE_REQUIRED_DETAIL } from "@/components/settings/host-scope/host-health";
import { HostUpdateRequiredAction } from "@/components/settings/host-scope/host-update-required-action";
import {
  HOST_UPDATE_SKEW_COPY,
  hostAppVersionFromDirectoryEntry,
} from "@/lib/host/version-skew-copy";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import { cn } from "@/lib/utils";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { TeamViewingHostReadContext } from "@/components/settings/host-scope/team-viewing-host-read-context";
import { CONFIGURATION_HOSTS_HIDDEN_NOTICE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { ComputerNeededActions } from "@/components/host/computer-needed-actions";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

// A host name inside this notice is the whole label of the action. The button
// base is one line (`whitespace-nowrap`, `shrink-0`); these overrides let that
// name wrap inside the card instead of widening it.
const HOST_SCOPE_WRAPPING_ACTION_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-start text-left whitespace-normal wrap-anywhere";

/**
 * The honest-state gate for a host-scoped panel. Its contract has two planes,
 * and keeping them distinct is the whole design:
 *
 * **Visibility and side-effects.** Three of the scope's states (`connecting`,
 * `unreachable`, `vanished`) MUST NOT show panel content or let it act,
 * because there is no client behind the host name at the top of the screen.
 * Leaving that decision to each panel is how the old surface ended up showing
 * one host's providers under another host's label. When the scope is not
 * usable this renders the state's notice, and the children are held inside a
 * hidden `<Activity>`: React tears their effects and subscriptions down, so a
 * query hook under the dead scope cannot fire — the same guarantee a full
 * unmount gave, without the cost below.
 *
 * **Component state.** A full unmount also destroyed every draft a panel held
 * — a hook being written, a pasted API key, an open dialog — on any TRANSIENT
 * same-host disconnect (host restart, sleep, relay blip). That produced a
 * per-editor stream of per-surface retention stores; the hidden
 * `<Activity>` retires the whole class, because React preserves the subtree's
 * state while it is hidden. The Activity is keyed by the host, so a REAL host
 * switch still discards everything: a draft belongs to one machine's files
 * and must never be re-pointed at another.
 *
 * `vanished` and the no-host states render the notice alone — there the host
 * is gone (or never resolved), so there is nothing a preserved draft could
 * honestly belong to.
 *
 * The scope's control lives in the sidebar, once. This renders no picker: it
 * is a readout plus, where a state is recoverable, the one action that
 * recovers it.
 */
export function HostScopeGate(props: {
  readonly scope: HostScope;
  /** What the panel shows once a client is genuinely available. */
  readonly children: ReactNode;
  /** Whole-page feedback only when there is no host or retry to show. */
  readonly loading?: ReactElement | null;
  /** Panel-specific loading shape, so `connecting` isn't a bare spinner. */
  readonly skeleton: ReactNode;
}): ReactNode {
  const { scope } = props;

  if (scope.status === "vanished" && scope.vanishedSelection !== null) {
    const selection = scope.vanishedSelection;
    return (
      <HostScopeNotice
        tone="warn"
        title={`${selection.name} is no longer here.`}
        detail={null}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={selection.forget}
            data-testid="host-scope-forget-vanished"
            className={HOST_SCOPE_WRAPPING_ACTION_CLASS}
          >
            Forget {selection.name}
          </Button>
        }
        testId="host-scope-vanished"
      />
    );
  }

  if (scope.status === "vanished") {
    return (
      <HostScopeNotice
        tone="warn"
        title={vanishedNoticeTitle(scope.hostLabel)}
        detail="It was removed from your account, or signed out. Nothing here can act on it."
        action={<BackToActive scope={scope} />}
        testId="host-scope-vanished"
      />
    );
  }

  // A failed list is NOT an empty account. Both render with no hosts in hand,
  // but "you own no machines" is a confident claim, and making it on the back
  // of a request that errored told people to go install a host they already
  // had. This branch precedes the empty one so the confident copy can only be
  // reached by a list that actually answered.
  if (scope.host === null && scope.listsFailed) {
    return (
      <HostScopeNotice
        tone="warn"
        title="Couldn't load your hosts"
        detail="The list of hosts on your account didn't come back. Nothing here is missing — it just hasn't loaded."
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={scope.retryLists}
            data-testid="host-scope-retry-lists"
          >
            Try again
          </Button>
        }
        testId="host-scope-lists-failed"
      />
    );
  }

  if (scope.host === null) {
    if (scope.isLoading && scope.retryEntryStatus === null && props.loading)
      return props.loading;
    return <EmptyHostNotice scope={scope} />;
  }

  const needsUpdate = hostScopeNeedsUpdate(scope.host);
  const usable = !needsUpdate && isHostScopeUsable(scope.status);
  let notice: ReactNode = null;
  if (needsUpdate) {
    notice = <HostUpdateNeededNotice host={scope.host} />;
  } else if (scope.status === "unreachable") {
    notice = <UnreachableNotice scope={scope} host={scope.host} retry={null} />;
  } else if (scope.status === "connecting") {
    notice = <>{props.skeleton}</>;
  }

  return (
    <>
      {notice}
      <HostScopeBody hostId={scope.host.hostId} usable={usable}>
        {props.children}
      </HostScopeBody>
    </>
  );
}

/** Local-row pages retain their drafts while their host needs an update. */
export function HostMinimumVersionGate(props: {
  readonly host: HostScopeOption | null;
  readonly children: ReactNode;
}): ReactNode {
  const blocked = hostScopeNeedsUpdate(props.host);
  return (
    <>
      {blocked && props.host !== null ? (
        <HostUpdateNeededNotice host={props.host} />
      ) : null}
      <HostScopeBody hostId={props.host?.hostId ?? null} usable={!blocked}>
        {props.children}
      </HostScopeBody>
    </>
  );
}

function HostScopeBody(props: {
  readonly hostId: string | null;
  readonly usable: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Activity key={props.hostId} mode={props.usable ? "visible" : "hidden"}>
      <PortalConcealmentProvider value={!props.usable}>
        <FrozenWhileConcealed usable={props.usable}>
          {props.children}
        </FrozenWhileConcealed>
      </PortalConcealmentProvider>
    </Activity>
  );
}

function HostUpdateNeededNotice(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  return (
    <HostScopeNotice
      tone="warn"
      title={HOST_UPDATE_SKEW_COPY.title}
      detail={HOST_UPDATE_REQUIRED_DETAIL}
      action={
        <HostUpdateRequiredAction
          hostId={props.host.hostId}
          buttonVariant="outline"
          detail={
            olderHostUpdateVariant(
              props.host.hostId,
              props.host.isActive,
              hostAppVersionFromDirectoryEntry(props.host.entry),
            ).detail
          }
          testId="host-scope-update-host"
        />
      }
      testId="host-scope-update-needed"
    />
  );
}

function EmptyHostNotice(props: { readonly scope: HostScope }): ReactNode {
  const { scope } = props;
  const servedByCloud = useServedByCloud();
  // A team's pages fill only from that team's own computer or sandbox, and
  // the sandbox started here is a Personal one.
  const teamPick = useEnvironmentPick().kind === "team";
  const retry =
    scope.retryEntryStatus === null ? null : (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={scope.retryEntryStatus}
      >
        Try again
      </Button>
    );
  if (servedByCloud && !scope.isLoading && !teamPick) {
    return (
      <HostScopeNotice
        tone="idle"
        title={null}
        detail={null}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <ComputerNeededActions placement={null} />
            {retry}
          </div>
        }
        testId="host-scope-empty"
      />
    );
  }
  let title = "No hosts yet";
  let detail: string | null =
    "Install the Traycer host on a computer and sign in — it appears here on its own.";
  if (scope.isLoading) {
    title = "Finding your hosts…";
    detail = null;
  } else if (scope.accountHasRegisteredHost) {
    ({ title, detail } = CONFIGURATION_HOSTS_HIDDEN_NOTICE);
  }
  return (
    <HostScopeNotice
      tone="idle"
      title={title}
      detail={detail}
      action={retry}
      testId="host-scope-empty"
    />
  );
}

/**
 * Holds the concealed subtree on its LAST USABLE render.
 *
 * Hiding alone is not enough: a hidden `<Activity>` still re-renders its
 * children when the panel above re-renders, and panels derive their tree
 * shape from client-bound queries. The moment the scope loses its client
 * those queries read as empty, the panel switches to its "unavailable"
 * branch, and the stateful editor underneath unmounts INSIDE the hidden
 * boundary — exactly the draft loss the Activity exists to prevent. The
 * comparator reports "equal" while the subtree is not usable, so React keeps
 * the last committed output (and its state) untouched until the scope is
 * usable again, when fresh props flow in as normal.
 */
const FrozenWhileConcealed = memo(
  function FrozenWhileConcealed(props: {
    readonly usable: boolean;
    readonly children: ReactNode;
  }) {
    return <>{props.children}</>;
  },
  (_prev, next) => !next.usable,
);

/**
 * The notice a scope's page shows while its listed host cannot be reached.
 * `retry` is the page's own Retry when the notice stands in for that page's
 * failed read, drawn before Back to; the gate's own notice has none.
 */
export function UnreachableNotice(props: {
  readonly scope: HostScope;
  readonly host: HostScopeOption;
  readonly retry: ReactNode;
}): ReactNode {
  const { scope, host, retry } = props;
  const servedByCloud = useServedByCloud();
  // Gated on `!scope.isViewingActive` — and that arm is live now, though
  // it genuinely was dead when this was written. The reasoning then was
  // that `deriveHostScopeStatus` answers "following" before it can ever
  // answer "unreachable", so the active host could not reach this branch.
  // Asking `connectable` BEFORE `isFollowing` — so an active host whose
  // directory entry goes `unavailable` stops mounting RPC panels — made
  // the combination reachable, and with it a button offering to take you
  // "Back to" the host you are already on by clearing an override that is
  // already null. There is nothing to return to, so nothing is offered:
  // the notice above already names the host and says why it is stuck.
  const back = scope.isViewingActive ? null : <BackToActive scope={scope} />;
  const recovery =
    retry === null || back === null ? (
      (retry ?? back)
    ) : (
      <div className="flex flex-wrap items-center gap-2">
        {retry}
        {back}
      </div>
    );
  return (
    <HostScopeNotice
      tone="warn"
      title={unreachableNoticeTitle(host)}
      // The two causes read the same to a user but have different fixes, so
      // the copy names which one this is rather than offering a generic
      // "try again" against a route that does not exist.
      detail={
        host.registered && !host.connectable
          ? "This host is in your account, but this app has no connection to it right now. Its status above is from your account, not a live link."
          : "No connection is available to this host."
      }
      action={
        // A sandbox comes back by its own Resume; a second one would be billed.
        servedByCloud && host.sandbox === null ? (
          <div className="flex flex-col items-start gap-2">
            {recovery}
            <ComputerNeededActions placement={null} />
          </div>
        ) : (
          recovery
        )
      }
      testId="host-scope-unreachable"
    />
  );
}

/**
 * "Back to" the app's active computer, drawn only when there is one: with
 * none, `returnToActive` lands on the first listed computer, which is the
 * card already shown.
 */
function BackToActive(props: { readonly scope: HostScope }): ReactNode {
  const { scope } = props;
  if (scope.readOnly || scope.activeHost === null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={scope.returnToActive}
      data-testid="host-scope-return-to-active"
      className={HOST_SCOPE_WRAPPING_ACTION_CLASS}
    >
      Back to {scope.activeHost.name}
    </Button>
  );
}

type HostReadFailureForm = "notice" | "line";

/**
 * What a page shows for a failed read of its host. When the computer never
 * answered: the away notice in place of a page body (`"notice"`), or its title
 * as a row's status line (`"line"`). For anything the computer answered: the
 * page's own line, `children`. A page that does not hold its scope names the
 * one it reads through: `"picked"` (`usePersonalHostScope`) or `"window"`
 * (`useAccountHostScope`), read only for a transport failure. A page body's
 * own Retry goes in `retry`, drawn with the notice; a row keeps its actions
 * beside the line.
 */
type HostReadFailureProps = {
  readonly scope: HostScope | "picked" | "window";
  readonly error: HostRpcError | null;
  readonly children: ReactNode;
} & (
  | { readonly form: "notice"; readonly retry: ReactNode }
  | { readonly form: "line" }
);

export function HostReadFailure(props: HostReadFailureProps): ReactNode {
  const { scope, error } = props;
  if (error === null || !isHostTransportFailure(error)) return props.children;
  return (
    <HostTransportFailure
      scope={scope}
      form={props.form}
      retry={props.form === "notice" ? props.retry : null}
    >
      {props.children}
    </HostTransportFailure>
  );
}

/**
 * {@link HostReadFailure} for a read served through the pool tier
 * (`usePoolTierHostClient`). The scope's computer answers that read only in a
 * build with no server pool, the same build fact the read routes on; in a
 * build with one, the pool answers, so a failure says nothing about the
 * computer and the page keeps its own line.
 */
export function PoolTierReadFailure(props: HostReadFailureProps): ReactNode {
  if (readProcessHostRpcTierPlan().pool !== null) return props.children;
  return <HostReadFailure {...props} />;
}

function HostTransportFailure(props: {
  readonly scope: HostScope | "picked" | "window";
  readonly form: HostReadFailureForm;
  readonly retry: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { scope, form, retry } = props;
  if (useContext(TeamViewingHostReadContext)) return props.children;
  if (scope === "picked") {
    return (
      <PickedHostUnreachable form={form} retry={retry}>
        {props.children}
      </PickedHostUnreachable>
    );
  }
  if (scope === "window") {
    return (
      <WindowHostUnreachable form={form} retry={retry}>
        {props.children}
      </WindowHostUnreachable>
    );
  }
  return (
    <ScopeUnreachable scope={scope} form={form} retry={retry}>
      {props.children}
    </ScopeUnreachable>
  );
}

function PickedHostUnreachable(props: {
  readonly form: HostReadFailureForm;
  readonly retry: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ScopeUnreachable
      scope={usePersonalHostScope()}
      form={props.form}
      retry={props.retry}
    >
      {props.children}
    </ScopeUnreachable>
  );
}

function WindowHostUnreachable(props: {
  readonly form: HostReadFailureForm;
  readonly retry: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ScopeUnreachable
      scope={useAccountHostScope()}
      form={props.form}
      retry={props.retry}
    >
      {props.children}
    </ScopeUnreachable>
  );
}

function ScopeUnreachable(props: {
  readonly scope: HostScope;
  readonly form: HostReadFailureForm;
  readonly retry: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { scope, form } = props;
  if (scope.host === null) return props.children;
  if (form === "line") return unreachableNoticeTitle(scope.host);
  return (
    <UnreachableNotice scope={scope} host={scope.host} retry={props.retry} />
  );
}

/** The card a host-scoped page shows in place of its body. */
export function HostScopeNotice(props: {
  readonly tone: "warn" | "idle";
  /** `null` where the action is the whole notice. */
  readonly title: string | null;
  readonly detail: string | null;
  readonly action: ReactNode;
  readonly testId: string;
}): ReactNode {
  return (
    <div
      // The notice swaps in for the panel body without a navigation, so
      // without a live region a screen reader hears nothing change. `warn`
      // states interrupt; `idle` states wait their turn.
      role={props.tone === "warn" ? "alert" : "status"}
      className="flex w-full min-w-0 flex-col items-start gap-2 rounded-lg border border-border/60 bg-card/40 px-5 py-6"
      data-testid={props.testId}
    >
      {props.title === null ? null : (
        <div
          className={cn(
            "font-medium text-ui-sm",
            props.tone === "warn"
              ? "text-warning-foreground"
              : "text-foreground",
          )}
        >
          {props.title}
        </div>
      )}
      {props.detail === null ? null : (
        <p className="max-w-[68ch] text-ui-sm text-muted-foreground">
          {props.detail}
        </p>
      )}
      {props.action}
    </div>
  );
}

/** The default `connecting` shape for panels with nothing more specific. */
export function HostScopeConnecting(props: {
  readonly hostName: string;
}): ReactNode {
  return (
    <div
      className="flex items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-5 py-6 text-ui-sm text-muted-foreground"
      data-testid="host-scope-connecting"
    >
      <AgentSpinningDots
        testId={undefined}
        variant="orbit"
        className={undefined}
        tone="muted"
      />
      Connecting to {props.hostName}…
    </div>
  );
}
