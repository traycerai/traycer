import type { QueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { AuthService, ChosenSignIn } from "@/lib/auth/auth-service";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  type HostRegistrationFields,
  admitted,
  needsSetup,
  readHostRegistrationEpoch,
  setupFor,
} from "./use-sandbox-setup-held";

// Keep session material out of query keys, including on a same-user sign-in.
const sessions = new WeakMap<
  AuthService,
  { chosen: ChosenSignIn; id: number }
>();
let nextSession = 0;

function sessionFor(auth: AuthService, userId: string) {
  const previous = sessions.get(auth);
  if (previous && auth.signInCurrent(previous.chosen))
    return previous.chosen.userId === userId ? previous : null;
  const chosen = auth.chosenSignIn();
  if (chosen.userId !== userId || !auth.signInCurrent(chosen)) return null;
  const session = { chosen, id: ++nextSession };
  sessions.set(auth, session);
  return session;
}

interface StatusContext {
  readonly binding: { readonly auth: AuthService } | null;
  readonly host: HostRegistrationFields | null;
  readonly client: QueryClient;
  readonly userId: string | null;
  readonly epoch: number;
}

export function postWakeStatus(
  { binding, host, client, userId, epoch }: StatusContext,
  row: SandboxSummary | null,
) {
  if (
    !row ||
    !row.environmentId ||
    !userId ||
    !binding ||
    !host ||
    !needsSetup(row) ||
    !admitted(row)
  )
    return null;
  const guard = setupFor(row.hostId);
  if (
    !guard?.proof ||
    !guard.stamp ||
    guard.report?.environmentId !== row.environmentId
  )
    return null;
  const { auth } = binding;
  const session = sessionFor(auth, userId);
  if (!session) return null;
  const identity = [
    "post-wake",
    session.id,
    row.id,
    row.environmentId,
    guard.stamp,
    epoch,
  ];
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "environment.status">(
      row.hostId,
      "environment.status",
      {},
    ),
    ...identity,
  ];
  const proof = guard.proof;
  function share() {
    const state = client.getQueryState(key);
    return canJoinStatus(client, key) || (!!state && proof.has(state));
  }
  function accept(answer: unknown) {
    const state = client.getQueryState(key);
    if (!state || state.isInvalidated || state.dataUpdateCount > 1)
      return false;
    if (state.status === "success" && state.data === answer) proof.add(state);
    return true;
  }
  return {
    accept,
    share,
    identity,
    key,
    proof: guard.proof,
    current: () =>
      auth.signInCurrent(session.chosen) &&
      readHostRegistrationEpoch(row.hostId) === epoch &&
      setupFor(row.hostId)?.stamp === guard.stamp &&
      setupFor(row.hostId)?.proof === guard.proof,
  };
}

// Only a first read can be joined. Leave polls, retries and explicit invalidations
// to their original owners, even in the same registration.
export function canJoinStatus(client: QueryClient, key: readonly unknown[]) {
  const state = client.getQueryState(key);
  return (
    !state ||
    (state.fetchStatus === "fetching" &&
      state.dataUpdateCount === 0 &&
      !state.isInvalidated &&
      state.errorUpdateCount === 0)
  );
}

export function runnerStatus(context: StatusContext, hostId: string) {
  const scope = postWakeStatus(context, setupFor(hostId)?.report ?? null);
  return scope && canJoinStatus(context.client, scope.key) ? scope : null;
}
