import { toast } from "sonner";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import {
  SANDBOX_ANSWER_ONCE_RECORDED_KEY,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxLifecycleVerbRequest,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  type SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import type { AuthService } from "@/lib/auth/auth-service";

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

async function stopListedSandbox(
  auth: AuthService,
  listing: Promise<SandboxListFetchResult>,
  hostId: string,
  { request, timeoutMs }: SandboxStopAsk,
): Promise<void> {
  const listed = await listing;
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
    stopped.kind === "ok" ||
    (stopped.kind === "refused" &&
      stopped.code === SANDBOX_REFUSAL_CODE_NOT_FOUND)
  )
    return;
  throw new SandboxOperationError(stopped);
}

/** Stops the sandbox on this host. */
export async function stopSandboxOfHost(
  auth: AuthService,
  hostId: string,
): Promise<void> {
  await stopListedSandbox(auth, auth.listSandboxes(), hostId, SIGN_OUT_ONE);
}

/**
 * Stops every sandbox signed in to the account, each on its own, one in use
 * too. Answers the names of those that may still be running, or null when the
 * sessions could not be read. It never throws: the sign-out goes on either way.
 */
export async function stopSignedInSandboxes(
  auth: AuthService,
): Promise<readonly string[] | null> {
  const read = await auth
    .fetchUserSessions(new AbortController().signal)
    .catch(() => null);
  if (read === null) return null;
  const sandboxes = read.sessions.filter(isSandboxSession);
  if (sandboxes.length === 0) return [];
  const listing = auth.listSandboxes();
  const unstopped = await Promise.all(
    sandboxes.map(({ hostId, displayLabel }) =>
      stopListedSandbox(auth, listing, hostId, SIGN_OUT_EVERYWHERE).then(
        () => [],
        () => [displayLabel ?? "Unnamed sandbox"],
      ),
    ),
  );
  return unstopped.flat();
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
