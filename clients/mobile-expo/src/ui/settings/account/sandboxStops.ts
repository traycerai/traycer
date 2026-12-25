import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { AccountReads } from "../accountReads";

type Stops = Pick<AccountReads, "sandboxes" | "stopSandbox" | "sessions">;

const stopped: ReadonlySet<HostSandboxState | null> = new Set([
  "stopping",
  "stopped",
  "released",
  "destroying",
  "destroyed",
] as const);
const waking: ReadonlySet<HostSandboxState> = new Set([
  "creating",
  "starting",
  "resuming",
] as const);

async function stop(
  account: Stops,
  listed: readonly SandboxSummary[],
  hostId: string,
  force: boolean,
) {
  const sandbox = listed.find((row) => row.hostId === hostId);
  // One that no longer exists needs no stop.
  if (sandbox === undefined) return;
  const answer = await account.stopSandbox(sandbox.id, force);
  if (
    answer.kind === "refused" &&
    answer.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
  )
    return;
  if (answer.kind !== "ok")
    throw new Error(
      (answer.kind === "refused" ? answer.message : null) ??
        "Couldn't stop this sandbox. Try again.",
    );
  // While a sandbox changes machines the server only notes the stop.
  if (!stopped.has(answer.state))
    throw new Error("This sandbox is changing state. Try again in a moment.");
}

/** Signing a sandbox out stops it. */
export async function stopSandboxOf(account: Stops, hostId: string) {
  const listed = await account.sandboxes();
  if (listed.kind !== "ok")
    throw new Error("Couldn't reach Traycer to stop this sandbox.");
  await stop(account, listed.response.sandboxes, hostId, false);
}

/**
 * Stops every sandbox signed in to the account, one in use too. Answers the
 * names of those that may still be running, or null when that could not be
 * read. It never throws: signing out goes on either way.
 */
export async function stopSignedInSandboxes(
  account: Stops,
): Promise<readonly string[] | null> {
  // Before the sessions, so one that finishes waking in between has a session.
  const listed = await account.sandboxes().catch(() => null);
  const rows = listed?.kind === "ok" ? listed.response.sandboxes : null;
  const sessions = await account.sessions().catch(() => null);
  if (sessions === null) return null;
  const signedIn = sessions.filter(
    (row): row is UserSessionListItem & { readonly hostId: string } =>
      row.clientKind === "sandbox" &&
      !row.revoked &&
      typeof row.hostId === "string",
  );
  if (rows === null)
    return signedIn.length === 0
      ? null
      : signedIn.map((row) => row.displayLabel ?? "Unnamed sandbox");
  const running = await Promise.all(
    signedIn.map(({ hostId, displayLabel }) =>
      stop(account, rows, hostId, true).then(
        () => [],
        () => [displayLabel ?? "Unnamed sandbox"],
      ),
    ),
  );
  const starting = rows.filter(
    (row) =>
      row.kind === "agent" &&
      row.createdBy === null &&
      waking.has(row.state) &&
      !signedIn.some(({ hostId }) => hostId === row.hostId),
  );
  return [...running.flat(), ...starting.map((row) => row.displayName)];
}
