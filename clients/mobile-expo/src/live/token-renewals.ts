import { startHostTokenRenewals } from "@traycer-clients/shared/auth/host-token-renewals";
import type { RequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { liveRemoteSessionHostIds } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { noteHostTokenRenewal } from "@/lib/host/host-door-observer";

/** Why the access check of one computer is delayed, if it is. */
interface Delay {
  /** The latest renewal's place in the order of renewals. */
  readonly place: number;
  /** The last renewal of its token that answered was late. */
  readonly token: boolean;
  /** Renewing the sign-in failed, and has not succeeded since. */
  readonly signIn: boolean;
}

const none: Delay = { place: 0, token: false, signIn: false };

/**
 * Keeps this phone's access to the computers it is connected to: renews each
 * one's token before it ends and whenever the sign-in's changes, and records a
 * renewal that is late. These are the rules of the reference's `HostRuntime`,
 * for one sign-in. Ends with `signal`.
 */
export function keepAccessRenewed({
  userId,
  signIn,
  runnerHost,
  signal,
}: {
  userId: string;
  signIn: RequestContextProvider;
  runnerHost: IRunnerHost;
  signal: AbortSignal;
}): void {
  const tokens = runnerHost.hostTokens;
  const delays = new Map<string, Delay>();
  let started = 0;
  const delayOf = (hostId: string) => delays.get(hostId) ?? none;
  const signedIn = () =>
    !signal.aborted && signIn.current()?.identity.userId === userId;

  function endSignInDelay(): void {
    for (const [hostId, delay] of [...delays]) {
      if (!delay.signIn) continue;
      delays.set(hostId, { ...delay, signIn: false });
      noteHostTokenRenewal(hostId, delay.token);
    }
  }

  async function renew(): Promise<void> {
    if (!signedIn()) return;
    endSignInDelay();
    const hostIds = [...liveRemoteSessionHostIds(userId)];
    if (hostIds.length === 0) return;
    const era = tokens.era(userId);
    started += 1;
    const place = started;
    for (const hostId of hostIds)
      delays.set(hostId, { ...delayOf(hostId), place });
    const renewal = await tokens.renew(userId, hostIds);
    if (renewal.kind !== "renewed" || !signedIn()) return;
    if (tokens.era(userId) !== era) return;
    for (const hostId of hostIds) {
      const delay = delayOf(hostId);
      // A later renewal of this computer answers for it.
      if (delay.place !== place) continue;
      const token = renewal.delayed.includes(hostId);
      delays.set(hostId, { ...delay, token });
      noteHostTokenRenewal(hostId, token || delay.signIn);
    }
  }

  const stops = [
    signIn.onChange(() => delays.clear()),
    signIn.onBearerRotated(() => void renew().catch(() => undefined)),
    signIn.onBearerRenewalDelayed(() => {
      if (!signedIn()) return;
      for (const hostId of liveRemoteSessionHostIds(userId)) {
        delays.set(hostId, { ...delayOf(hostId), signIn: true });
        noteHostTokenRenewal(hostId, true);
      }
    }),
    startHostTokenRenewals({
      tokens,
      userId: () => (signedIn() ? userId : null),
      localHostId: () => null,
      onAuthChanged: (listener) => signIn.onChange(listener),
      onLocalHostChanged: () => () => undefined,
      onSystemResumed(listener) {
        const subscription = runnerHost.onSystemResumed(listener);
        return () => subscription.dispose();
      },
    }),
  ];
  signal.addEventListener("abort", () => stops.forEach((stop) => stop()), {
    once: true,
  });
}
