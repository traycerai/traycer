import {
  createHostMintRecords,
  hostTokenWrite,
  isIssuedHostTokenEra,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import type {
  HostToken,
  HostTokenChange,
} from "@traycer-clients/shared/auth/host-token-store";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  NO_ISSUED_HOST_TOKEN_ERA,
  type HostTokensBridgeSurface,
} from "../ipc-contracts/host-token-types";

/**
 * Reads come from a copy main keeps current; every mint happens in main. An entry
 * is read only in the era main last reported for its person, and an answer from an
 * era this window has left is dropped. A forget takes nothing in until main answers it.
 * The copy counts as loaded once main's snapshot of the signed-in person's tokens
 * is taken in, or could not be had (then it is loaded empty).
 */
export function createDesktopHostTokenSource(
  bridge: HostTokensBridgeSurface,
): HostTokenSource {
  const copy = new Map<
    string,
    { readonly token: HostToken; readonly era: number }
  >();
  const listeners = new Set<(change: HostTokenChange) => void>();
  const reported = new Map<string, number>();
  // How this window's asks ended, for every client in it: `lastFailureOf` is a
  // synchronous read, so it cannot ask main.
  const records = createHostMintRecords();
  const keyOf = (userId: string, hostId: string): string =>
    `${userId}\u0000${hostId}`;
  const announce = (
    userId: string,
    hostId: string,
    replaced: string | null,
  ): void => {
    for (const listener of Array.from(listeners))
      listener({ userId, hostId, replaced });
  };
  const dropPerson = (userId: string): void => {
    for (const key of Array.from(copy.keys())) {
      if (!key.startsWith(`${userId}\u0000`)) continue;
      copy.delete(key);
      announce(userId, key.slice(userId.length + 1), null);
    }
  };
  // Every era that crosses the bridge, whichever way it came: anything that
  // is not an era main issues reads as none, and is never taken in.
  const issued = (era: number): number =>
    isIssuedHostTokenEra(era) ? era : NO_ISSUED_HOST_TOKEN_ERA;
  // Takes in an era main reported. A newer one means another window signed
  // this person out: what this window held of theirs goes with it.
  const learn = (userId: string, reportedEra: number): void => {
    const era = issued(reportedEra);
    if (era === NO_ISSUED_HOST_TOKEN_ERA) return;
    const known = reported.get(userId);
    if (known !== undefined && era <= known) return;
    reported.set(userId, era);
    if (known !== undefined) dropPerson(userId);
  };
  // The one way a token enters this window's copy: main's change events, its
  // snapshot, and the replies to an obtain or an adoption main kept. Each is
  // what main held when it was sent, and they can arrive out of order, so a
  // token replaces one this copy holds only as main's store decides it
  // ({@link hostTokenWrite}), with `replaces` what main's write
  // replaced, for a change event, and what an obtain was sent to replace, for
  // its reply. It is the only place this
  // window announces a token, and it announces only when its copy changed: a
  // change event and a reply carrying the token the copy already holds, in
  // the same era, announce it once between them.
  const apply = (
    userId: string,
    hostId: string,
    token: HostToken | null,
    reportedEra: number,
    replaces: string | null,
  ): void => {
    const era = issued(reportedEra);
    if (era === NO_ISSUED_HOST_TOKEN_ERA) return;
    learn(userId, era);
    if (reported.get(userId) !== era) return;
    const key = keyOf(userId, hostId);
    const holding = copy.get(key);
    if (
      token === null
        ? holding === undefined
        : holding?.era === era && holding.token.token === token.token
    )
      return;
    if (
      token !== null &&
      holding !== undefined &&
      holding.era === era &&
      hostTokenWrite(token, holding.token, replaces) === null
    )
      return;
    if (token === null) copy.delete(key);
    else copy.set(key, { token, era });
    announce(userId, hostId, holding?.token.token ?? null);
  };
  // Main's era, read now. Anything that is not an era main issues reads as
  // none, and the work that asked for it keeps nothing.
  const eraOf = (userId: string): number => {
    const era = issued(bridge.era(userId));
    if (era === NO_ISSUED_HOST_TOKEN_ERA) return era;
    learn(userId, era);
    return era;
  };
  const stillIn = (userId: string, began: number, answered: number): boolean =>
    issued(answered) === began && reported.get(userId) === began;
  // Pairs a change reached before the snapshot was taken in: the change is
  // the newer of the two. Kept beside `apply`'s order because a change may
  // remove the pair, which no token order covers.
  const delivered = new Set<string>();
  let guarded: boolean | undefined;
  let probing: Promise<void> | undefined;
  // A failed initial read says nothing about main's capabilities. Retry only
  // for a numbered request. Changes since startup own the mirror now.
  function probeGuard() {
    probing ??= Promise.resolve()
      .then(() => bridge.snapshot())
      .then(
        (reply) => {
          guarded = reply.guarded === true;
        },
        () => undefined,
      )
      .finally(() => {
        probing = undefined;
      });
    return probing;
  }
  let isLoaded = false;
  bridge.subscribe((change) => {
    if (!isLoaded) delivered.add(keyOf(change.userId, change.hostId));
    // What main's write replaced: a copy still holding exactly that token
    // drops it as main did, as the window that asked does with its reply.
    apply(
      change.userId,
      change.hostId,
      change.token,
      change.era,
      change.replaced,
    );
  });
  // Asked after subscribing, so no change falls between the two. An entry of
  // an era older than one this window already took in is dropped by `apply`.
  const loaded = Promise.resolve()
    .then(() => bridge.snapshot())
    .then(
      (reply) => {
        guarded = reply.guarded === true;
        const userId = reply.userId;
        if (userId === null) return;
        for (const { hostId, token } of reply.tokens)
          if (!delivered.has(keyOf(userId, hostId)))
            apply(userId, hostId, token, reply.era, null);
      },
      () => undefined,
    )
    .then(() => {
      isLoaded = true;
      delivered.clear();
    });
  const current = (userId: string, hostId: string): HostToken | null => {
    const entry = copy.get(keyOf(userId, hostId));
    if (entry === undefined) return null;
    return entry.era === reported.get(userId) ? entry.token : null;
  };
  return {
    current,
    loaded: () => isLoaded,
    whenLoaded: () => loaded,
    heldFor: (userId) => {
      const held = new Map<string, HostToken>();
      const era = reported.get(userId);
      for (const [key, entry] of copy) {
        if (entry.era === era && key.startsWith(`${userId}\u0000`))
          held.set(key.slice(userId.length + 1), entry.token);
      }
      return held;
    },
    obtain: async (userId, hostId, fresh, { owner, sessionCurrent }) => {
      // Its place in the order, before any wait.
      const started = records.start();
      const era = eraOf(userId);
      if (era === NO_ISSUED_HOST_TOKEN_ERA) return { kind: "superseded" };
      const remote = sessionCurrent?.remote;
      const wanted = () =>
        !sessionCurrent || (sessionCurrent() && eraOf(userId) === era);
      // Settle the initial mirror before dispatch. A late snapshot of our
      // own write would otherwise bypass the check on the invoke reply.
      if (sessionCurrent && !isLoaded) await loaded;
      if (
        owner &&
        remote?.registrationRevision !== undefined &&
        guarded === undefined &&
        wanted()
      )
        await probeGuard();
      if (
        !wanted() ||
        (remote &&
          (!owner || (!guarded && remote.registrationRevision !== undefined)))
      )
        return { kind: "superseded" };
      // The token this copy held as it asked: the one the ask replaces.
      const replaces = current(userId, hostId)?.token ?? null;
      // Main keeps each observed process's mints apart by this value, read now.
      const reply = await bridge.obtain(
        userId,
        hostId,
        fresh,
        era,
        owner === null
          ? null
          : { observed: owner.observed, ...(remote ? { remote } : {}) },
        replaces,
      );
      learn(userId, reply.era);
      if (!stillIn(userId, era, reply.era) || !wanted())
        return { kind: "superseded" };
      // Only the token main holds now: a mint main declined to write is
      // never taken in.
      if (reply.outcome.kind === "ok" && reply.held)
        apply(userId, hostId, reply.outcome.token, reply.era, replaces);
      if (!wanted()) return { kind: "superseded" };
      // Only what main kept as how the ask ended, under the sign-in main
      // still holds: main mints with its own sign-in and judges a refusal by
      // it, so the record carries that sign-in's key and is read only while
      // main holds the same one. A mint never started for a replaced process
      // says nothing of authn.
      if (
        owner !== null &&
        reply.recorded &&
        reply.signIn !== null &&
        reply.signIn === bridge.signIn(userId) &&
        reply.outcome.kind !== "process-replaced"
      )
        records.record(
          owner,
          userId,
          era,
          reply.signIn,
          started,
          reply.outcome.kind,
        );
      return reply.outcome;
    },
    // Read against main now, as `hostTokensEra` and `hostTokensSignIn` answer
    // it: a record is this window's answer only in main's current era and for
    // the sign-in main holds now; an unknown key answers as no record.
    lastFailureOf: (userId, owner) => {
      const era = reported.get(userId);
      if (era === undefined) return null;
      return records.lastFailureOf(
        owner,
        userId,
        era,
        (signIn) =>
          bridge.signIn(userId) === signIn &&
          issued(bridge.era(userId)) === era,
      );
    },
    renew: async (userId, hostIds) => {
      const era = eraOf(userId);
      if (era === NO_ISSUED_HOST_TOKEN_ERA) return { kind: "superseded" };
      const reply = await bridge.renew(userId, hostIds, era);
      learn(userId, reply.era);
      return stillIn(userId, era, reply.era)
        ? reply.renewal
        : { kind: "superseded" };
    },
    adopt: async (userId, hostId, token, era, stillWanted) => {
      if (era === NO_ISSUED_HOST_TOKEN_ERA) return false;
      const observed = processReleasedHosts.currentInstance(hostId).observed;
      const remote = stillWanted.remote;
      if (remote && !isLoaded) await loaded;
      const wanted = () => stillWanted() && (!remote || eraOf(userId) === era);
      if (
        remote?.registrationRevision !== undefined &&
        guarded === undefined &&
        wanted()
      )
        await probeGuard();
      if (!wanted() || (!guarded && remote?.registrationRevision !== undefined))
        return false;
      const reply = await bridge.adopt(userId, hostId, token, era, {
        observed,
        ...(remote ? { remote } : {}),
      });
      learn(userId, reply.era);
      if (!reply.kept || !stillIn(userId, era, reply.era) || !wanted())
        return false;
      apply(userId, hostId, token, era, null);
      return !remote || wanted();
    },
    forgetUser: async (userId) => {
      const started = reported.get(userId);
      const reply = await bridge.forgetUser(userId);
      if (issued(reply.era) !== NO_ISSUED_HOST_TOKEN_ERA) {
        learn(userId, reply.era);
      } else if (reported.get(userId) === started) {
        reported.delete(userId);
        dropPerson(userId);
      }
    },
    era: eraOf,
    signInKey: (userId) => bridge.signIn(userId),
    signInEndsAt: (userId) => bridge.signInEndsAt(userId),
    // Main mints with its own verified sign-in.
    bindSignIn: () => undefined,
    // Main judges a refusal against its own sign-in.
    bindSignInSync: () => undefined,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
