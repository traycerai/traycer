import { toast } from "sonner";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_ANSWER_ONCE_RECORDED_KEY,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxLifecycleVerbRequest,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  type SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import type { AuthService } from "@/lib/auth/auth-service";

/** The states a stop ends in, or that lead there by themselves. */
const STOPPED_STATES: ReadonlySet<HostSandboxState | null> = new Set([
  "stopping",
  "stopped",
  "released",
  "destroying",
  "destroyed",
] as const);

/** On its way up: it has no session yet, and the server refuses to stop it. */
const WAKING_STATES: ReadonlySet<HostSandboxState> = new Set([
  "creating",
  "starting",
  "resuming",
] as const);

interface SandboxStopAsk {
  readonly request: SandboxLifecycleVerbRequest;
  readonly timeoutMs: number;
}

const SIGN_OUT_ONE: SandboxStopAsk = {
  request: {
    gesture: null,
    // The disk's save after the stop is recorded can take minutes.
    [SANDBOX_ANSWER_ONCE_RECORDED_KEY]: true,
  },
  timeoutMs: SANDBOX_VERB_FETCH_TIMEOUT_MS,
};

/** Signing out everywhere stops a sandbox in use too, ending its work. */
const SIGN_OUT_EVERYWHERE: SandboxStopAsk = {
  request: { ...SIGN_OUT_ONE.request, force: true },
  // A stop already sent runs on past this wait.
  timeoutMs: 30_000,
};

/** A signed-in sandbox: signing it out stops it. */
export function isSandboxSession(
  session: UserSessionListItem,
): session is UserSessionListItem & { readonly hostId: string } {
  return (
    session.clientKind === "sandbox" &&
    !session.revoked &&
    typeof session.hostId === "string"
  );
}

/** The list also holds the teams' sandboxes; only an agent one names its creator. */
function isOwnWakingSandbox(row: SandboxSummary): boolean {
  return (
    row.kind === "agent" &&
    row.createdBy === null &&
    WAKING_STATES.has(row.state)
  );
}

async function stopListedSandbox(
  auth: AuthService,
  listed: SandboxListFetchResult,
  hostId: string,
  { request, timeoutMs }: SandboxStopAsk,
): Promise<void> {
  if (listed.kind !== "ok") throw new SandboxOperationError(listed);
  const sandbox = listed.response.sandboxes.find(
    (row) => row.hostId === hostId,
  );
  // One that no longer exists needs no stop.
  if (sandbox === undefined) return;
  const stopped = await auth.runSandboxVerb(
    sandbox.id,
    "stop",
    request,
    timeoutMs,
  );
  if (
    stopped.kind === "refused" &&
    stopped.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
  )
    return;
  if (stopped.kind !== "ok") throw new SandboxOperationError(stopped);
  // While a sandbox changes machines the server only notes the stop.
  if (!STOPPED_STATES.has(stopped.state))
    throw new Error("This sandbox is changing state. Try again in a moment.");
}

/** Stops the sandbox on this host. */
export async function stopSandboxOfHost(
  auth: AuthService,
  hostId: string,
): Promise<void> {
  await stopListedSandbox(
    auth,
    await auth.listSandboxes("stop-session:mutation"),
    hostId,
    SIGN_OUT_ONE,
  );
}

/**
 * Stops every sandbox signed in to the account, each on its own, one in use
 * too. Answers the names of those that may still be running, the person's own
 * waking ones among them, or null when that could not be read. It never
 * throws: the sign-out goes on either way.
 */
export async function stopSignedInSandboxes(
  auth: AuthService,
): Promise<readonly string[] | null> {
  // Before the sessions, so one that finishes waking in between has a session.
  const listed = await auth
    .listSandboxes("stop-session:mutation")
    .catch((): SandboxListFetchResult => ({
      kind: "network-error",
      detail: "The sandboxes could not be listed.",
    }));
  const read = await auth
    .fetchUserSessions(new AbortController().signal)
    .catch(() => null);
  if (read === null) return null;
  const sandboxes = read.sessions.filter(isSandboxSession);
  if (listed.kind !== "ok" && sandboxes.length === 0) return null;
  const unstopped = await Promise.all(
    sandboxes.map(({ hostId, displayLabel }) =>
      stopListedSandbox(auth, listed, hostId, SIGN_OUT_EVERYWHERE).then(
        () => [],
        () => [displayLabel ?? "Unnamed sandbox"],
      ),
    ),
  );
  const waking =
    listed.kind === "ok"
      ? listed.response.sandboxes.filter(
          (row) =>
            isOwnWakingSandbox(row) &&
            !sandboxes.some(({ hostId }) => hostId === row.hostId),
        )
      : [];
  return [...unstopped.flat(), ...waking.map(({ displayName }) => displayName)];
}

/** Takes what {@link stopSignedInSandboxes} answered, once signed out. */
export function warnSandboxesStillRunning(
  names: readonly string[] | null,
): void {
  if (names !== null && names.length === 0) return;
  toast.warning("Sandboxes may still be running", {
    description:
      names === null
        ? "Sign in again to check."
        : `${names.join(", ")}. Sign in again to stop them.`,
    duration: Infinity,
  });
}
