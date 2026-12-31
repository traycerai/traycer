/**
 * Docs: see ../../SETTINGS.md (Permissions).
 * Update that file whenever this settings surface changes.
 */
import { Fragment, useState, type ReactNode } from "react";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";

/** Each tab checks its own read method. The probe calls host.status. */
type AutoModeTabMethod =
  | "autoJudge.get"
  | "autoPolicy.get"
  | "autoJudge.listRecent"
  | "permissionAllows.list";

/**
 * First mount needs a usable scope, binding and confirmed support.
 * On a temporary disconnect HostScopeGate hides the body in Activity,
 * suspending effects and subscriptions. Keep its last binding for that host so
 * Rules drafts survive. HostScopeGate owns connection messages.
 *
 * A negative verdict stops the tab RPCs that could disprove it. Probe the
 * scoped client with a bounded baseline read while support is unknown or
 * denied. Version or connectivity changes allow another probe.
 *
 * Remount on host changes to drop machine-specific judge picks and on viewer
 * changes to prevent saving another user's draft. Cache partitioning alone
 * cannot reset a mounted editor. Settings keeps Rules edits per viewer in
 * useRulesEdit because policy belongs to the account across hosts. Encode the
 * pair as JSON because host IDs can contain colons.
 */
export function AutoModeHostGate(props: {
  readonly method: AutoModeTabMethod;
  /** The one sentence for a host that answered and lacks `method`. */
  readonly unsupported: ReactNode;
  readonly children: (hostId: string | null) => ReactNode;
}): ReactNode {
  const scope = usePersonalHostScope();
  const realBinding = useHostBinding();
  const scopedBinding = useScopedHostBinding(scope);
  const support = useHostMethodSupport(scope.hostId, props.method);
  const viewerUserId = useCloudChatViewerId();
  useHostCapabilityProbe({
    client: scope.client,
    stale: support !== true,
    incarnation: [
      scope.host?.version ?? null,
      scope.host?.connectable ?? false,
    ],
  });

  const usable = isHostScopeUsable(scope.status);
  const binding = scopedBinding ?? realBinding;
  const held = useHeldBinding(
    usable && support === true && binding !== null
      ? { scopeHostId: scope.hostId, binding }
      : null,
  );
  const shown = gatedBinding({
    hostId: scope.hostId,
    usable,
    support,
    binding,
    held,
  });
  if (shown === "unsupported") return props.unsupported;
  if (shown === null) return null;
  return (
    <HostRuntimeContext.Provider value={shown}>
      <Fragment key={JSON.stringify([viewerUserId, scope.hostId])}>
        {props.children(scope.hostId)}
      </Fragment>
    </HostRuntimeContext.Provider>
  );
}

type GateBinding = HostRuntimeBinding<HostRpcRegistry>;

/**
 * Store the scope's host separately. A following binding tracks the effective
 * host with its own hostId set to null.
 */
interface HeldBinding {
  readonly scopeHostId: string | null;
  readonly binding: GateBinding;
}

/**
 * The binding drives rendering, so keep it in state. Compare members to avoid
 * rerender loops when callers recreate equivalent bindings.
 */
function useHeldBinding(live: HeldBinding | null): HeldBinding | null {
  const [held, setHeld] = useState(live);
  if (live !== null && (held === null || !sameHeld(live, held))) {
    setHeld(live);
  }
  return live ?? held;
}

function sameHeld(a: HeldBinding, b: HeldBinding): boolean {
  return a.scopeHostId === b.scopeHostId && sameBinding(a.binding, b.binding);
}

function sameBinding(a: GateBinding, b: GateBinding): boolean {
  return (
    a.hostId === b.hostId &&
    a.hostClient === b.hostClient &&
    a.runtime === b.runtime &&
    a.directory === b.directory &&
    a.auth === b.auth
  );
}

function gatedBinding(input: {
  readonly hostId: string | null;
  readonly usable: boolean;
  readonly support: boolean | null;
  readonly binding: GateBinding | null;
  readonly held: HeldBinding | null;
}): GateBinding | "unsupported" | null {
  // Never reuse another machine's binding, even if an outer key is missing.
  const held =
    input.held !== null && input.held.scopeHostId === input.hostId
      ? input.held.binding
      : null;
  if (!input.usable) return held;
  // During a new handshake, unknown support with a binding keeps the old body
  // or stays silent until the host answers.
  if (input.support === null && input.binding !== null) return held;
  if (input.support !== true || input.binding === null) return "unsupported";
  return input.binding;
}

export function AutoModeUnsupportedLine(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <p
      className="px-1 text-ui-sm text-muted-foreground"
      data-testid="auto-mode-unsupported"
    >
      {props.children}
    </p>
  );
}
