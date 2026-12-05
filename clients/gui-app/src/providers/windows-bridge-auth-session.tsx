import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { accountPlacementUnavailable } from "@/lib/persist/preference-storage";
import { useEffect, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { appLogger } from "@/lib/logger";
import { useAuthService, useHostDirectory } from "@/lib/host";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { authSessionRefusedToast } from "@/lib/toast/channels";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import { authQueryKeys } from "@/lib/query-keys";
import type { AuthService, AuthSessionSnapshot } from "@/lib/auth/auth-service";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import { startDesktopAccountRetirements } from "@/providers/desktop-account-retirement";
import type {
  DesktopAuthProjection,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";

/**
 * Cross-window auth-projection bridge for the desktop windows bridge.
 *
 * This is the explicit persistence-boundary path for raw bearer material
 * between sibling windows. It MUST live below `HostRuntimeProvider` so it
 * can talk to `AuthService` directly through the boundary surface
 * (`getCurrentSessionSnapshot` / `onSessionSnapshotChange` /
 * `ingestProjectedSessionSnapshot`) instead of routing the bearer through
 * the public `useAuthStore` runtime state.
 *
 * Behavior:
 *
 *   - Outbound (this window → bridge): subscribes to
 *     `auth.onSessionSnapshotChange` and projects each snapshot into
 *     `bridge.authSession.set(...)`. Same-user refresh and signed-out
 *     transitions are forwarded so sibling windows stay in sync.
 *   - Inbound (bridge → this window): subscribes to
 *     `bridge.authSession.onChange` and forwards each inbound snapshot to
 *     `auth.ingestProjectedSessionSnapshot(...)`. The auth service
 *     re-validates the bearer through AuthnV3 before minting a fresh
 *     `RequestContext`, then writes only `status / profile / contextMetadata`
 *     into the public store.
 *
 * The component renders its `children` so it can sit transparently inside
 * the host-runtime children tree.
 */
/**
 * How often, while main holds this window's session as the local computer
 * only, the window hands it over again. Main fetches its signing keys at most
 * once a minute, so a shorter interval only meets its cooldown.
 */
const LOCAL_HOLD_RESEND_MS = 60_000;

/** Reask an active registry query once after its current attempt settles. */
function recoverRegisteredHostsQuery(
  queryClient: QueryClient,
  auth: AuthService,
  era: AuthEra,
  isCurrent: () => boolean,
): (() => void) | null {
  const key = authQueryKeys.registeredHosts(auth, era.identity);
  const cache = queryClient.getQueryCache();
  const query = cache.find({ queryKey: key, exact: true });
  if (query === undefined || !query.isActive()) return null;
  const reask = (): void => {
    if (isCurrent() && query.isActive() && query.state.status === "error") {
      void queryClient.refetchQueries(
        { queryKey: key, exact: true, type: "active" },
        { cancelRefetch: false },
      );
    }
  };
  if (query.state.fetchStatus === "idle") {
    reask();
    return null;
  }
  const stop = cache.subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed" || !query.isActive() || !isCurrent()) {
      stop();
    } else if (
      event.type === "updated" &&
      (event.action.type === "error" ||
        (event.action.type === "success" && event.action.manual !== true) ||
        query.state.fetchStatus === "idle")
    ) {
      stop();
      if (event.action.type === "error") reask();
    }
  });
  return stop;
}

export interface WindowsBridgeAuthSessionBridgeProps {
  readonly children: ReactNode;
}

export function WindowsBridgeAuthSessionBridge(
  props: WindowsBridgeAuthSessionBridgeProps,
): ReactNode {
  const bridge = useWindowsBridge();
  const auth = useAuthService();
  const directory = useHostDirectory();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (bridge === null) {
      return;
    }

    let active = true;
    let stopQueryRecovery: (() => void) | null = null;
    // The commit currently being ingested. Outbound is suppressed only when
    // it is that same commit, so a local switch to another account during
    // the await is still written.
    let inboundCommit: string | null = null;
    let lastWrittenSerialized: string | null = null;
    let lastLocalRestoreSerialized: string | null = null;
    // The session main refused for want of its signing keys (no network) and
    // now holds as the local computer only, and the one whose local restore
    // is in flight. One restore per held session.
    let heldLocally: string | null = null;
    let restoringLocally: string | null = null;
    // Numbers each local restore the fallback starts, and moves on a release,
    // so an earlier restore's answer never settles a later one's state.
    let localRestoreAttempt = 0;
    let localHoldResendTimer: number | null = null;
    // The held session main has since judged bad: told once and, for the
    // verdicts authn can settle, asked about once - not once per tick.
    let judgedHeld: string | null = null;

    const releaseLocalHold = (): void => {
      heldLocally = null;
      restoringLocally = null;
      localRestoreAttempt += 1;
      judgedHeld = null;
      if (localHoldResendTimer !== null) {
        window.clearInterval(localHoldResendTimer);
        localHoldResendTimer = null;
      }
    };

    const restoreLocal = (
      snapshot: AuthSessionSnapshot,
      onSettled: ((restored: boolean) => void) | null,
    ): void => {
      if (
        bridge.authSession.restoreLocal === undefined ||
        snapshot.token === null ||
        snapshot.profile === null
      ) {
        onSettled?.(false);
        if (snapshot.profile !== null)
          accountPlacementUnavailable(snapshot.profile.userId);
        return;
      }
      const { userId, userName, avatarUrl, displayCachedAvatar } =
        snapshot.profile;
      const provisionalAvatar =
        displayCachedAvatar === true
          ? { userName, avatarUrl: avatarUrl ?? null }
          : snapshot.desktopAvatar;
      const expected = {
        userId,
        token: snapshot.token,
        ...(provisionalAvatar === undefined ? {} : { provisionalAvatar }),
      };
      const serialized = JSON.stringify(expected);
      // A caller that waits on the answer (the fallback) keys itself, and a
      // skipped restore would never answer it.
      if (onSettled === null && lastLocalRestoreSerialized === serialized)
        return;
      lastLocalRestoreSerialized = serialized;
      const finishFailedRestore = (unavailable: boolean): void => {
        if (disposed || lastLocalRestoreSerialized !== serialized) return;
        lastLocalRestoreSerialized = null;
        if (
          unavailable &&
          auth.getCurrentSessionSnapshot().token === expected.token
        ) {
          accountPlacementUnavailable(expected.userId);
        }
      };
      void bridge.authSession.restoreLocal(expected).then(
        (result) => {
          onSettled?.(result === "restored");
          if (result === "restored") return;
          finishFailedRestore(result === "unavailable");
          if (result === "unavailable") {
            authSessionRefusedToast.warning(
              "Traycer could not read your local session. Reload the window to try again.",
            );
          }
        },
        () => {
          onSettled?.(false);
          finishFailedRestore(true);
          appLogger.warn(
            "[auth] could not restore the desktop local session",
            {},
          );
          authSessionRefusedToast.warning(
            "Traycer could not restore your local session. Reload the window to try again.",
          );
        },
      );
    };

    const writeOutbound = (snapshot: AuthSessionSnapshot): void => {
      // Only a signed-in session is held: a sign-out, a sign-in starting or a
      // session demoted to unverified (which restores locally on its own)
      // ends the hold and its timer.
      if (snapshot.status !== "signed-in") releaseLocalHold();
      if (snapshot.status === "signing-in") {
        stopQueryRecovery?.();
        stopQueryRecovery = null;
        // No longer the commit last written. A later confirmation of that
        // session has to be applied, not dropped as this window's own echo.
        lastWrittenSerialized = null;
        return;
      }
      if (snapshot.status === "signed-out") {
        stopQueryRecovery?.();
        stopQueryRecovery = null;
        // A failed attempt is display. An unclassified sign-out says nothing.
        // Clearing the latch lets main's confirmation of a write that was
        // still in flight land after this local sign-out.
        lastWrittenSerialized = null;
        return;
      }
      if (
        snapshot.status === "unverified" ||
        (snapshot.profile?.displayCachedAvatar === true &&
          bridge.authSession.restoreLocal !== undefined)
      ) {
        stopQueryRecovery?.();
        stopQueryRecovery = null;
        // Main needs a local identity to select the already-running host.
        // It matches the exact file-backed pair before accepting the local
        // identity and its optional cached presentation.
        // Clear the verified echo latch so a same-token promotion is published.
        lastWrittenSerialized = null;
        restoreLocal(snapshot, null);
        return;
      }
      lastLocalRestoreSerialized = null;
      const desktopSnapshot = toDesktopSnapshot(snapshot);
      const serialized = serializeDesktopSnapshot(desktopSnapshot);
      if (
        serialized === inboundCommit ||
        serialized === lastWrittenSerialized
      ) {
        return;
      }
      stopQueryRecovery?.();
      stopQueryRecovery = null;
      // A different session (a rotated token, another sign-in) is not the one
      // held: it is handed over afresh and takes its own fallback if it must.
      if (heldLocally !== null && heldLocally !== serialized)
        releaseLocalHold();
      lastWrittenSerialized = serialized;
      const era = auth.currentAuthEra();
      const isCurrent = (): boolean => {
        const live = auth.currentAuthEra();
        return (
          active &&
          lastWrittenSerialized === serialized &&
          live.identity === era.identity &&
          live.credentialGeneration === era.credentialGeneration &&
          serializeDesktopSnapshot(
            toDesktopSnapshot(auth.getCurrentSessionSnapshot()),
          ) === serialized
        );
      };
      const recoverAcceptedDirectory = (): void => {
        if (desktopSnapshot.status !== "signed-in" || !isCurrent()) return;
        stopQueryRecovery = recoverRegisteredHostsQuery(
          queryClient,
          auth,
          era,
          isCurrent,
        );
        // Join an in-flight read, then reask if discovery still failed.
        void (async () => {
          if (!isCurrent()) return;
          if (directory.isRefreshing()) await directory.refreshForEra(era);
          if (!isCurrent() || !directory.hasFailedDiscovery()) return;
          await directory.refreshForEra(era);
        })().catch((cause: unknown) => {
          appLogger.warn("[auth] could not refresh hosts after verification", {
            cause: cause instanceof Error ? cause.message : String(cause),
          });
        });
      };
      void bridge.authSession.set(desktopSnapshot).then(
        (result) => {
          if (result.outcome === "accepted" && desktopSnapshot.token !== null) {
            auth.acknowledgeDesktopCredential(desktopSnapshot.token);
          }
          if (result.outcome !== "refused") {
            releaseLocalHold();
            if (result.outcome === "accepted") recoverAcceptedDirectory();
            return;
          }
          // The latch is an echo suppressor, not a record of what the bridge
          // holds: a refused write left nothing there, so keeping it latched
          // makes the very next projection of the SAME snapshot a no-op and
          // the window never re-attempts. Cleared only while the latch is
          // still this write's - a newer projection has already superseded it.
          const current = lastWrittenSerialized === serialized;
          if (current) lastWrittenSerialized = null;
          // Main cannot reach its signing keys: restore the local computer as an unverified
          // session would and hand this session over again until main verifies it. No toast;
          // every other refusal adopts nothing.
          if (result.reason === "key-source-unavailable") {
            // A superseded write's answer decides nothing: the current
            // write's own answer takes the fallback, silently.
            if (!current) return;
            if (heldLocally === serialized || restoringLocally === serialized)
              return;
            restoringLocally = serialized;
            localRestoreAttempt += 1;
            const attempt = localRestoreAttempt;
            restoreLocal(snapshot, (restored) => {
              if (attempt !== localRestoreAttempt) return;
              restoringLocally = null;
              if (!restored) return;
              heldLocally = serialized;
              localHoldResendTimer ??= window.setInterval(
                resendWhileHeldLocally,
                LOCAL_HOLD_RESEND_MS,
              );
            });
            return;
          }
          if (heldLocally !== null && current) {
            // Told once per judged session. A verdict authn can settle is asked at once: a
            // refresh is handed over, a rejection demotes to unverified (local only), an
            // unreachable authn leaves the hold.
            if (judgedHeld === serialized) return;
            judgedHeld = serialized;
            if (
              result.reason === "bad-signature" ||
              result.reason === "unknown-signing-key" ||
              result.reason === "expired"
            ) {
              void auth.revalidateCurrentContext().catch((cause: unknown) => {
                appLogger.warn("[auth] could not revalidate a held session", {
                  cause: loggableIpcError(cause),
                });
              });
            }
          }
          authSessionRefusedToast.warning(
            describeAuthSessionRefusalReason(result.reason),
          );
        },
        (cause: unknown) => {
          // An IPC invoke that REJECTS - the main handler threw, the channel is
          // absent, the window is being destroyed - leaves exactly the stuck
          // latch the refusal branch above exists to prevent, plus an unhandled
          // rejection. Same clearing rule, so the next projection of the same
          // snapshot is attempted again.
          if (lastWrittenSerialized === serialized)
            lastWrittenSerialized = null;
          appLogger.warn("[auth] could not write the desktop auth session", {
            cause: loggableIpcError(cause),
          });
        },
      );
    };

    // The way back from a local hold: hand the same session over again so main
    // can verify it. A hand-over still in flight holds the latch, so an
    // attempt never overlaps another.
    const resendWhileHeldLocally = (): void => {
      if (heldLocally === null) return;
      writeOutbound(auth.getCurrentSessionSnapshot());
    };

    const ingestInbound = (
      snapshot: DesktopAuthProjection,
      initial: boolean,
    ): Promise<void> | undefined => {
      // Main's answer, settled or not, is what this window knows of it.
      auth.observeMainSession(snapshot);
      if (snapshot.established === false) return;
      if (snapshot.token !== null && snapshot.credentialVersion > 0) {
        auth.acknowledgeDesktopCredential(snapshot.token);
      }
      // A window normally restores the local identity from its own startup
      // read. A joiner can use the held main projection if that read failed.
      // Main restores an unverified session only while it holds no verified
      // one, and each window follows the file there through its own read.
      if (
        snapshot.status === "unverified" &&
        !initial &&
        snapshot.profile?.provisionalAvatar === undefined &&
        snapshot.credentialEnd === undefined
      )
        return;
      // A signed-in session from main is one it verified: no local hold left.
      if (snapshot.status === "signed-in") releaseLocalHold();
      const serialized = serializeDesktopSnapshot(snapshot);
      if (serialized === lastWrittenSerialized) {
        return;
      }
      stopQueryRecovery?.();
      stopQueryRecovery = null;
      lastWrittenSerialized = serialized;
      inboundCommit = serialized;
      const projection = fromDesktopSnapshot(snapshot);
      return auth.ingestProjectedSessionSnapshot(projection).finally(() => {
        if (inboundCommit === serialized) inboundCommit = null;
      });
    };

    let sessionRevision = 0;
    let presentationRevision = 0;
    let disposed = false;
    const inboundSubscription = bridge.authSession.onChange((snapshot) => {
      sessionRevision += 1;
      void ingestInbound(snapshot, false);
    });
    // A TERMINAL verdict loss also needs an explicit revocation.
    // Local restoration above grants no cloud verdict and does not demote
    // an existing main session, so terminal revocation travels on its own
    // channel. Main drops its verification of the session it holds - what the
    // jar plane's principal reads - and fans the session back out UNCHANGED,
    // which every window's latch reads as an echo. The latch here stays put
    // for the same reason: a later sign-in carries a new bearer, so it is a
    // new serialization and is written. A desktop shell built before the
    // channel existed has no `revoke`; it keeps the pre-channel behaviour.
    const revokeSubscription = auth.onCloudAuthorizationRevoked((revoked) => {
      const pending = bridge.authSession.revoke?.(
        revoked.token,
        revoked.revocation,
      );
      if (pending === undefined) return;
      void pending.catch((cause: unknown) => {
        appLogger.warn("[auth] could not revoke the desktop auth session", {
          cause: loggableIpcError(cause),
        });
      });
    });

    // The INBOUND half of the same edge: another window lost its verdict and
    // main has fanned that out here. Without this the demotion was strictly
    // window-local - main's own verification went, but this renderer's store
    // stayed `signed-in` and kept dispatching cloud work on the refused
    // bearer until it happened to revalidate on its own. `onChange` cannot
    // carry it: main republishes the SAME snapshot, which `ingestInbound`
    // above discards as an echo by design.
    //
    // The service fences on the bearer and no-ops when this window holds a
    // different (or already-unverified) session, so an unordered revoke that
    // lands after a fresh sign-in here leaves that session alone. A desktop
    // shell built before the channel existed has no `onVerificationRevoked`;
    // it keeps the pre-channel behaviour.
    const verdictLossSubscription =
      bridge.authSession.onVerificationRevoked?.(
        (rejectedToken, revocation) => {
          auth.ingestCloudAuthorizationRevoked(rejectedToken, revocation);
        },
      ) ?? null;

    const readRetirements = bridge.authSession.readAccountRetirements;
    const acknowledgeRetirements =
      bridge.authSession.acknowledgeAccountRetirements;
    const retirements =
      readRetirements === undefined || acknowledgeRetirements === undefined
        ? null
        : startDesktopAccountRetirements({
            read: readRetirements,
            acknowledge: acknowledgeRetirements,
            failed: (error) =>
              appLogger.warn("[auth] could not reconcile staged account data", {
                cause: loggableIpcError(error),
              }),
          });
    const retiredFanOut =
      bridge.authSession.onAccountRetired?.((retirement) => {
        if (retirements !== null) {
          if (
            "accountHash" in retirement ||
            retirement.retirementId !== undefined
          ) {
            retirements.hear();
            return;
          }
        }
        auth.ingestAccountRetired(retirement);
      }) ?? null;
    const presentationSubscription =
      bridge.authSession.onPresentation?.((presentation) => {
        presentationRevision += 1;
        auth.ingestPresentation(presentation);
      }) ?? null;

    const readSessionRevision = sessionRevision;
    const readPresentationRevision = presentationRevision;
    void bridge.authSession
      .get()
      .then((snapshot) => {
        if (disposed) return;
        const attempt = snapshot.attempt;
        if (
          presentationRevision === readPresentationRevision &&
          attempt !== null &&
          attempt !== undefined
        ) {
          auth.ingestPresentation({ ...attempt, kind: "signing-in" });
        }
        if (sessionRevision !== readSessionRevision) return undefined;
        if (snapshot.status !== "signed-out" || snapshot.established === true)
          return ingestInbound(snapshot, true);
        // Main holds nothing yet: no sign-out to show, but an answer.
        auth.observeMainSession(snapshot);
        return undefined;
      })
      .catch((cause: unknown) => {
        appLogger.warn("[auth] could not read the desktop auth session", {
          cause: loggableIpcError(cause),
        });
      });
    const sessionSubscription = auth.onSessionSnapshotChange(writeOutbound);

    const disposeWake = onWakeReconnect(resendWhileHeldLocally);

    return () => {
      active = false;
      stopQueryRecovery?.();
      disposed = true;
      presentationRevision += 1;
      disposeWake();
      releaseLocalHold();
      sessionSubscription.dispose();
      inboundSubscription.dispose();
      revokeSubscription.dispose();
      verdictLossSubscription?.dispose();
      retirements?.dispose();
      retiredFanOut?.dispose();
      presentationSubscription?.dispose();
    };
  }, [auth, bridge, directory, queryClient]);

  return <>{props.children}</>;
}

function toDesktopSnapshot(
  snapshot: AuthSessionSnapshot,
): DesktopAuthSessionSnapshot {
  if (
    snapshot.status === "signed-in" &&
    snapshot.token !== null &&
    snapshot.profile !== null
  ) {
    return {
      status: "signed-in",
      token: snapshot.token,
      profile: snapshot.profile,
      credentialVersion: 0,
    };
  }
  return {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

function fromDesktopSnapshot(
  snapshot: DesktopAuthProjection,
): AuthSessionSnapshot {
  if (snapshot.status === "signed-in" || snapshot.status === "unverified") {
    return {
      status: snapshot.status,
      token: snapshot.token,
      profile: snapshot.profile,
      contextMetadata: null,
      signedOutCause: null,
      credentialEnd: snapshot.credentialEnd,
      desktopAvatar: snapshot.profile?.provisionalAvatar,
    };
  }
  if (snapshot.status === "signing-in") {
    return {
      status: "signing-in",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: null,
    };
  }
  // The only signed-out main fans out is a session it ended.
  return {
    status: "signed-out",
    token: null,
    profile: null,
    contextMetadata: null,
    signedOutCause: "retired",
    credentialEnd: snapshot.credentialEnd,
  };
}

const AUTH_SESSION_REFUSAL_COPY: Record<
  DesktopAuthSessionRefusalReason,
  string
> = {
  "malformed-token": "the sign-in token was malformed",
  "unsupported-algorithm": "the sign-in token used an unsupported algorithm",
  "unknown-signing-key": "the sign-in token's signing key was not recognized",
  "key-source-unavailable": "the signing-key source was unavailable",
  "bad-signature": "the sign-in token's signature did not verify",
  expired: "the sign-in token had expired",
  "issuer-mismatch": "the sign-in token's issuer did not match",
  "audience-mismatch": "the sign-in token's audience did not match",
  "subject-mismatch": "the sign-in token's subject did not match",
};

/** Names the refusal category in plain words. Never renders the token. */
function describeAuthSessionRefusalReason(
  reason: DesktopAuthSessionRefusalReason,
): string {
  return `Traycer could not verify this sign-in with the auth service (${AUTH_SESSION_REFUSAL_COPY[reason]}). Sign out and back in.`;
}

function serializeDesktopSnapshot(snapshot: DesktopAuthProjection): string {
  return JSON.stringify({
    status: snapshot.status,
    token: snapshot.token,
    profileUserId: snapshot.profile?.userId ?? null,
    provisionalAvatar: snapshot.profile?.provisionalAvatar,
    credentialEnd: snapshot.credentialEnd,
  });
}
