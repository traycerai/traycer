import { OFFLINE_LABEL } from "@/lib/host/lease-unavailability";
import {
  sandboxOperationalLine,
  sandboxRestingTitle,
} from "@/components/hosts/sandbox-card-model";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { hostRunningSummary } from "@/lib/host/host-running-sessions";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";

/** What the page knows of what is open on the host. */
export type HostRunningState =
  | { readonly kind: "reported"; readonly sessions: HostStatusSessions }
  /** A sandbox that is not awake: nothing can be open on it. */
  | {
      readonly kind: "resting";
      readonly title: string;
      readonly line: string | null;
    }
  | { readonly kind: "offline" | "network" }
  | { readonly kind: "connecting" }
  | { readonly kind: "unreadable" }
  /** A host too old to say. */
  | { readonly kind: "unsupported" };

export function hostRunningState(input: {
  readonly usable: boolean;
  readonly networkBlocked?: boolean;
  readonly connecting: boolean;
  readonly sandbox: HostScopeSandbox | null;
  /** The status read: `undefined` until it answers. */
  readonly status:
    | { readonly sessions?: HostStatusSessions | null | undefined }
    | undefined;
  readonly statusFailed: boolean;
  /** Whether that answer is current (`canonicalReadIsLive`). */
  readonly statusLive: boolean;
}): HostRunningState {
  if (!input.usable) {
    const { sandbox } = input;
    const title = sandboxRestingTitle(sandbox?.state ?? null);
    // A cached list's rest may have ended since.
    if (sandbox !== null && title !== null && sandbox.cachedListOnly !== true) {
      return {
        kind: "resting",
        title,
        line: sandboxOperationalLine(sandbox.state, sandbox.frozen),
      };
    }
    if (input.connecting) return { kind: "connecting" };
    return { kind: input.networkBlocked ? "network" : "offline" };
  }
  if (input.statusFailed) return { kind: "unreadable" };
  if (input.status === undefined) return { kind: "connecting" };
  if (!input.statusLive) return { kind: "unreadable" };
  const sessions = input.status.sessions ?? null;
  return sessions === null
    ? { kind: "unsupported" }
    : { kind: "reported", sessions };
}

/** Overview's words for it. An unknown is never "None". */
export function hostRunningLine(state: HostRunningState): string | null {
  switch (state.kind) {
    case "reported":
      return hostRunningSummary(state.sessions);
    case "resting":
      return "None";
    case "network":
      return OFFLINE_LABEL.network;
    case "offline":
      return "Not known while offline";
    case "unreadable":
      return "Couldn't be read";
    case "unsupported":
      return "Not reported";
    case "connecting":
      return null;
  }
}
