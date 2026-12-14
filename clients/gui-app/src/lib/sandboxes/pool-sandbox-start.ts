import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  SandboxCreateAccepted,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryService } from "@/lib/host";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { ActivationOutcome } from "@/components/settings/host-scope/use-host-scope";
import { toastWakeFailed } from "@/lib/sandboxes/sandbox-wake";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";

interface PoolSandboxStart {
  readonly accepted: SandboxCreateAccepted;
  readonly directory: HostDirectoryService;
  readonly current: () => boolean;
  readonly personal: boolean;
  readonly activate: (
    option: HostScopeOption,
    report: (show: () => void) => void,
    current: () => boolean,
  ) => Promise<ActivationOutcome>;
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  readonly place: (hostId: string) => void;
  /**
   * Runs once the sandbox serves: as the app's serving computer for a
   * Personal start, or placed on this surface for a team's.
   */
  readonly served: (() => void) | null;
  /** The created sandbox's row as the list last read it. */
  readonly row: () => SandboxSummary | undefined;
  readonly onRowRead: (check: () => void) => () => void;
}

type StartEnd = "failed" | "ended";

/** Only a read row ends a start that never serves: no wait runs out. */
function startEnd(row: SandboxSummary | undefined): StartEnd | null {
  switch (row?.state) {
    case "failed":
      return "failed";
    case "destroying":
    case "destroyed":
      return "ended";
    default:
      return null;
  }
}

function ready(hostId: string, personal: boolean): boolean {
  const { leases, servingPeer } = useSelectionAuthorityStore.getState();
  return (
    (!personal ||
      (servingPeer?.kind === "computer" && servingPeer.hostId === hostId)) &&
    leases.some((lease) => lease.hostId === hostId && lease.status === "ready")
  );
}

function watch<T>(
  read: () => T | null,
  subscribe: (check: () => void) => () => void,
): { readonly answer: Promise<T>; readonly stop: () => void } {
  let stop = (): void => undefined;
  const answer = new Promise<T>((resolve) => {
    const check = (): void => {
      const found = read();
      if (found !== null) resolve(found);
    };
    stop = subscribe(check);
    check();
  });
  return { answer, stop };
}

function settleReadiness(
  input: PoolSandboxStart,
  outcome: "ready" | "sign-in-ended" | StartEnd | (() => void),
): void {
  if (outcome === "sign-in-ended" || outcome === "ended") return;
  if (!input.current()) return;
  if (outcome === "failed") {
    toastWakeFailed();
  } else if (outcome === "ready") {
    if (!input.personal) input.place(input.accepted.hostId);
    input.served?.();
  } else {
    outcome();
  }
}

export async function finishPoolSandboxStart(
  input: PoolSandboxStart,
): Promise<void> {
  const { accepted, directory, current, personal } = input;
  const { hostId, sandbox } = accepted;
  const signInEnded = watch<"sign-in-ended">(
    () => (current() ? null : "sign-in-ended"),
    useAuthStore.subscribe,
  );
  const fail = (): void => {
    if (current()) toastWakeFailed();
  };
  const ended = watch(() => startEnd(input.row()), input.onRowRead);
  let transport: AttributableDurableStreamTransport | null = null;
  try {
    const listed = watch<HostDirectoryEntry>(
      () => {
        const entry = directory.findById(hostId);
        if (personal || dialableHostEndpoint(entry) !== null) return entry;
        return null;
      },
      (check) => {
        const subscription = directory.onChange(check);
        return () => subscription.dispose();
      },
    );
    const entry = await Promise.race([
      listed.answer,
      signInEnded.answer,
      ended.answer,
    ]).finally(listed.stop);
    if (entry === "sign-in-ended" || entry === "ended" || !current()) return;
    if (entry === "failed") {
      fail();
      return;
    }
    const wake = Promise.withResolvers<() => void>();
    if (personal) {
      const [option] = buildHostScopeOptions({
        directory: [entry],
        registry: [],
        sandboxes: [sandbox],
        localHostId: null,
        activeHostId: null,
        hasLiveSession: () => ready(hostId, false),
        leases: useSelectionAuthorityStore.getState().leases,
        authorityAttached: useSelectionAuthorityStore.getState().attached,
        localService: undefined,
        localPlatform: null,
        localHostSettingUp: false,
        localHostTerminalRunNote: null,
        nowMs: Date.now(),
      });
      const outcome = await input.activate(option, wake.resolve, current);
      if (!current() || outcome === "reported") return;
      if (outcome === "declined") {
        fail();
        return;
      }
    } else if (!ready(hostId, false)) {
      // Team hosts are ineligible for the app-wide dial. Keep a session until
      // the surface can claim its pin and open its own connection.
      transport = input.openTransport(hostId);
    }

    // The sandbox may be serving already when activation answers.
    const connected = watch(
      () => (ready(hostId, personal) ? "ready" : null),
      useSelectionAuthorityStore.subscribe,
    );
    const outcome = await Promise.race([
      connected.answer,
      wake.promise,
      signInEnded.answer,
      ended.answer,
    ]).finally(connected.stop);
    settleReadiness(input, outcome);
  } finally {
    signInEnded.stop();
    ended.stop();
    transport?.close();
  }
}
