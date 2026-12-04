import { readLeaseBearer } from "@traycer-clients/shared/auth/bearer-source";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import {
  isIssuedHostTokenEra,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import type { HostTokenChange } from "@traycer-clients/shared/auth/host-token-store";
import { acquireCliSignIn, type CliSignInHandle } from "./cli-host-tokens";
import type { HostAuth } from "./host-auth";

/** A remote session keeps this source while its task follows a permitted sign-in. */
export function createTaskRemoteTokenSource(
  auth: HostAuth,
  initial: CliSignInHandle,
  signal: AbortSignal,
  hostId: string,
  currentBearer: () => string | null,
) {
  let active = initial;
  let stopped = false;
  let era = 0;
  let recorded: {
    readonly source: HostTokenSource;
    readonly native: number;
    readonly era: number;
  } | null = null;
  const listeners = new Set<(change: HostTokenChange) => void>();
  let unsubscribe = listen(initial);
  let tail: Promise<void> = Promise.resolve();

  function listen(handle: CliSignInHandle): () => void {
    return handle.tokens.remoteSource.subscribe((change) => {
      if (!stopped && active === handle)
        for (const listener of listeners) listener(change);
    });
  }
  function snapshot(userId: string) {
    const source = active.tokens.remoteSource;
    const native = source.era(userId);
    if (!isIssuedHostTokenEra(native)) return { source, native, era: native };
    if (
      recorded === null ||
      recorded.source !== source ||
      recorded.native !== native
    ) {
      recorded = { source, native, era: era++ };
    }
    return recorded;
  }
  const source: HostTokenSource = {
    current: (userId, hostId) =>
      active.tokens.remoteSource.current(userId, hostId),
    loaded: () => active.tokens.remoteSource.loaded(),
    whenLoaded: () => active.tokens.remoteSource.whenLoaded(),
    heldFor: (userId) => active.tokens.remoteSource.heldFor(userId),
    obtain: async (userId, hostId, fresh, ask) => {
      const owner = active;
      const answer = await owner.tokens.remoteSource.obtain(
        userId,
        hostId,
        fresh,
        ask,
      );
      return owner === active && !stopped ? answer : { kind: "superseded" };
    },
    lastFailureOf: (userId, owner) =>
      active.tokens.remoteSource.lastFailureOf(userId, owner),
    renew: (userId, hostIds) =>
      active.tokens.remoteSource.renew(userId, hostIds),
    adopt: (userId, hostId, token, expected, stillWanted) => {
      const captured = snapshot(userId);
      if (captured.era !== expected || stopped) return Promise.resolve(false);
      return captured.source.adopt(
        userId,
        hostId,
        token,
        captured.native,
        () => !stopped && snapshot(userId).era === expected && stillWanted(),
      );
    },
    adoptWithSignal: (
      userId,
      hostId,
      token,
      expected,
      stillWanted,
      writeSignal,
    ) => {
      const captured = snapshot(userId);
      if (
        captured.era !== expected ||
        stopped ||
        captured.source.adoptWithSignal === undefined
      )
        return Promise.resolve(false);
      return captured.source.adoptWithSignal(
        userId,
        hostId,
        token,
        captured.native,
        () => !stopped && snapshot(userId).era === expected && stillWanted(),
        writeSignal,
      );
    },
    forgetUser: (userId) => active.tokens.remoteSource.forgetUser(userId),
    forgetSession: (userId, family) =>
      active.tokens.remoteSource.forgetSession?.(userId, family) ??
      Promise.resolve(),
    ...(initial.tokens.remoteSource.sessionScoped === undefined
      ? {}
      : { sessionScoped: initial.tokens.remoteSource.sessionScoped }),
    era: (userId) => snapshot(userId).era,
    signInKey: (userId) => active.tokens.remoteSource.signInKey(userId),
    signInEndsAt: (userId) => active.tokens.remoteSource.signInEndsAt(userId),
    bindSignIn: (signIn) => active.tokens.remoteSource.bindSignIn(signIn),
    bindSignInSync: (sync) => active.tokens.remoteSource.bindSignInSync(sync),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const ensure = (
    token: string,
    stillWanted: () => boolean,
  ): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      if (
        stopped ||
        signal.aborted ||
        !stillWanted() ||
        currentBearer() !== token
      )
        return false;
      const held = readLeaseBearer(active.lease);
      if (held === token) return true;
      if (
        held !== null &&
        readAccessTokenFamilyId(held) === readAccessTokenFamilyId(token)
      ) {
        await active.revalidator.adoptStoredSignIn();
        return (
          !stopped &&
          !signal.aborted &&
          stillWanted() &&
          currentBearer() === token &&
          readLeaseBearer(active.lease) === token
        );
      }
      const next = await acquireCliSignIn({ ...auth, token }, signal);
      if (
        stopped ||
        signal.aborted ||
        !stillWanted() ||
        currentBearer() !== token ||
        readLeaseBearer(next.lease) !== token
      ) {
        next.dispose();
        return false;
      }
      const old = active;
      unsubscribe();
      active = next;
      recorded = null;
      unsubscribe = listen(next);
      old.dispose();
      for (const listener of listeners)
        listener({ userId: auth.userId, hostId, replaced: null });
      return true;
    };
    const result = tail.then(run, run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  return {
    source,
    ensure,
    close: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      active.dispose();
      listeners.clear();
    },
  };
}
