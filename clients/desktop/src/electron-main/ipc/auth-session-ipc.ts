import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import { createDesktopBearerVerifier } from "../auth/bearer-verifier";
import { describeLogError, log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import type {
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
  DesktopAuthVerificationRevoked,
} from "../../ipc-contracts/window-types";
import { parseDesktopAuthSession } from "./ipc-parsers";
import type { SignInRetirementKey } from "@traycer-clients/shared/auth/account-retirement";

interface AuthSessionIpcBridge {
  readonly authTokenStore?:
    | {
        reconcileAccountRetirements?(): Promise<void>;
        readSignInKey?(token: string): Promise<SignInRetirementKey | null>;
      }
    | undefined;
  readonly options: { readonly authnBaseUrl: string };
  readonly authSession: Pick<
    DesktopAuthSession,
    | "get"
    | "getProjection"
    | "beginCredentialSet"
    | "discardCredentialSet"
    | "setVerified"
    | "revokeVerification"
    | "on"
    | "off"
  >;
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (event: unknown, ...args: unknown[]) => unknown,
  ): void;
  fanOut(channel: string, payload: unknown): void;
}

export function registerAuthSessionIpc(
  bridge: AuthSessionIpcBridge,
  onCommittedChange: () => void,
): void {
  bridge.handleInvoke(RunnerHostInvoke.authSessionGet, () =>
    bridge.authSession.getProjection(),
  );

  // Which sign-in a window's bearer belongs to, so the window can tell two
  // sign-ins of one account apart. `null` is evidence main cannot give.
  bridge.handleInvoke(
    RunnerHostInvoke.authSessionReadSignInKey,
    async (_event, token: unknown): Promise<SignInRetirementKey | null> => {
      const store = bridge.authTokenStore;
      if (typeof token !== "string" || token.length === 0) return null;
      if (store?.readSignInKey === undefined) return null;
      try {
        return await store.readSignInKey(token);
      } catch (error) {
        log.warn("[auth] could not read the sign-in key", {
          error: describeLogError(error),
        });
        return null;
      }
    },
  );

  // Verification happens HERE, at the set, and not at the reads: main derives
  // the jar plane's bearer and userId from this session, so a shape-only parse
  // would let any renderer name the account main then speaks for.
  const bearerVerifier = createDesktopBearerVerifier({
    authnBaseUrl: bridge.options.authnBaseUrl,
    fetchImpl: (input, init) => fetch(input, init),
    now: () => Date.now(),
  });

  bridge.handleInvoke(
    RunnerHostInvoke.authSessionSet,
    async (_event, snapshot: unknown): Promise<DesktopAuthSessionSetResult> => {
      const parsed = parseDesktopAuthSession(snapshot);
      if (parsed.token === null || parsed.profile === null) {
        // No bearer: presentation and unclassified sign-out. They do not
        // replace the committed session and do not advance its fence.
        return { outcome: "accepted", credentialVersion: 0 };
      }
      // Taken before the await: this set is the newest intent from here until
      // another begins, and the JWKS round-trip is where a sibling window's
      // set (or sign-out) can overtake it. The commit below is dropped if a
      // newer one COMMITTED meanwhile - a newer set that was refused, or is
      // still verifying, supersedes nothing (`DesktopAuthSession.setVerified`).
      // The credential version is assigned here, before the await, so a
      // retirement of this credential can fence the set while JWKS is held.
      const generation = bridge.authSession.beginCredentialSet(parsed);
      try {
        const reason = await bearerVerifier.verify(
          parsed.token,
          parsed.profile.userId,
        );
        if (reason !== null) {
          // The previous session - possibly a verified one - stays exactly as
          // it was. The reason is a statement about the token, never about
          // who sent it, so it is the whole of what this line may carry.
          log.warn("[auth] refused an unverifiable auth session", { reason });
          return { outcome: "refused", reason };
        }
        if (bridge.authSession.get().token !== parsed.token) {
          await bridge.authTokenStore?.reconcileAccountRetirements?.();
        }
        // Reported, not swallowed: an `accepted` for a set main did not
        // install would leave the sender believing main holds what it sent.
        return bridge.authSession.setVerified(parsed, generation)
          ? {
              outcome: "accepted",
              credentialVersion: bridge.authSession.get().credentialVersion,
            }
          : { outcome: "superseded" };
      } finally {
        // On every path, a throw included: the version this set took must not
        // stay pending, where a later retirement of a different credential
        // would see it, and the bearer it carries is no longer in flight.
        bridge.authSession.discardCredentialSet(generation);
      }
    },
  );

  // The renderer's terminal verdict loss. Not a session transition - the
  // session main holds stays as it is and fans out unchanged - only the
  // verification behind it goes, which is what the jar plane reads. The
  // revoke names the bearer it is about: windows' IPC is unordered, so one
  // that arrives after a sibling's fresh sign-in must not strip THAT session
  // (`DesktopAuthSession.revokeVerification`). A revoke without a bearer
  // names nothing and is dropped. The revocation scope rides along for the
  // other windows only; main's own withdrawal does not depend on it.
  bridge.handleInvoke(
    RunnerHostInvoke.authSessionRevoke,
    (_event, rejectedToken: unknown, revocation: unknown) => {
      if (typeof rejectedToken !== "string") return;
      bridge.authSession.revokeVerification(rejectedToken);
      // Withdrawing main's verification protects what MAIN speaks for. It
      // does nothing for the other renderers: the fan-out above republishes
      // the same snapshot, every window's latch discards it as an echo, and
      // their auth stores keep reading `signed-in` and dispatching cloud work
      // on the bearer authn has already refused - until each happens to
      // revalidate on its own. This is the edge that tells them, on its own
      // channel and naming the bearer so each can fence it. The originating
      // window included: its own demotion has already run, and re-ingesting a
      // bearer it no longer holds verified is a no-op there.
      const revoked: DesktopAuthVerificationRevoked = {
        token: rejectedToken,
        revocation: revocation === "user-epoch" ? "user-epoch" : null,
      };
      bridge.fanOut(RunnerHostEvent.authVerificationRevoked, revoked);
    },
  );

  const onAuthSessionChange = (snapshot: DesktopAuthSessionSnapshot): void => {
    onCommittedChange();
    const { credentialEnd } = bridge.authSession.getProjection();
    bridge.fanOut(
      RunnerHostEvent.authSessionChange,
      credentialEnd === undefined ? snapshot : { ...snapshot, credentialEnd },
    );
  };
  bridge.authSession.on("change", onAuthSessionChange);
  bridge.disposeFns.push(() => {
    bridge.authSession.off("change", onAuthSessionChange);
  });

  bridge.fanOut(
    RunnerHostEvent.authSessionChange,
    bridge.authSession.getProjection(),
  );
}
