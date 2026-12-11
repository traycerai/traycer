/**
 * The line a signed-in person sees while the app's access to a computer cannot
 * be renewed, with the real parts joined: the real `AuthService` (its refresh
 * scheduler and rotate), the real `HostRuntime`, the real host-token source
 * (minting over `fetch`), `noteHostTokenRenewal` as the provider wires it, and
 * the rendered `AccessCheckNotice`. The only stand-in is the sign-in service,
 * a `fetch` that answers, then refuses every connection, then answers again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { AccessCheckNotice } from "@/components/home/access-check-notice";
import {
  AUTHN_BASE,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  PROFILE,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import type { HostTokenRenewal } from "@traycer-clients/shared/auth/host-token-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  appHostDoorObserver,
  noteHostTokenRefusal,
} from "@/lib/host/host-door-observer";
import {
  hostDoorStateFor,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const USER_ID = "user-1";
const COMPUTER = "outage-computer";
const NOTICE = "Access checks are delayed. You can keep working.";
const MINUTE_MS = 60_000;
const THIRTY_MINUTES_MS = 30 * MINUTE_MS;
const OTHER_USER_ID = "user-2";

type Service = "answering" | "unreachable" | "host-token-refused";

function jwtLivingFor(lifeMs: number, userId: string): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({
    id: userId,
    exp: Math.trunc((Date.now() + lifeMs) / 1000),
  })}.signature`;
}

interface Harness {
  readonly env: OwnEnvironmentAuthRuntime;
  readonly transport: OwnEnvironmentTransport;
  readonly restoreFetch: () => void;
  readonly signInToken: string;
  setService: (service: Service) => void;
  refreshCalls: () => number;
  /** Refreshes the app asked for, whether or not the service answered. */
  refreshAttempts: () => number;
  /** The next list of signed-in sessions is answered even while the service is away. */
  answerNextSessionsList: () => void;
  /** The service refuses this sign-in when asked who it belongs to. */
  refuseSignIn: (token: string) => void;
  /** The service answers `bearer`'s identity check as `userId`. */
  knowSignInAs: (bearer: string, userId: string) => void;
  /** The next refresh is held until `failHeldRefresh`, which refuses the connection. */
  holdNextRefresh: () => void;
  failHeldRefresh: () => void;
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Signed in, the computer's host-token held, the clock faked, the notice not shown. */
async function startSignedInHoldingToken(
  signInLifeMs: number,
  bootService: Service,
): Promise<Harness> {
  let service: Service = bootService;
  let refreshCalls = 0;
  let refreshAttempts = 0;
  let sessionListAnswers = 0;
  const refusedSignIns = new Set<string>();
  const signInOwners = new Map<string, string>();
  let holdRefresh = false;
  let heldRefresh: ((reason: Error) => void) | null = null;
  const transport = installOwnEnvironmentTransport((request) => {
    const path = request.url.pathname;
    if (request.url.origin !== AUTHN_BASE) return undefined;
    if (path === "/api/v3/user/negotiated" || path === "/api/v3/user") {
      const bearer = request.headers.get("Authorization")?.slice(7) ?? "";
      if (refusedSignIns.has(bearer))
        return new Response(null, { status: 401 });
      const owner = signInOwners.get(bearer);
      if (owner === undefined) return undefined;
      return jsonResponse(200, {
        ...PROFILE,
        user: { ...PROFILE.user, id: owner },
        userSubscription: { ...PROFILE.userSubscription, userID: owner },
      });
    }
    if (path === "/api/v3/user/sessions") {
      return jsonResponse(200, { sessions: [] });
    }
    if (path === "/api/v3/auth/refresh") {
      refreshCalls += 1;
      const token = jwtLivingFor(60 * MINUTE_MS, USER_ID);
      return jsonResponse(200, { token, refreshToken: `${token}-refresh` });
    }
    if (path === `/api/v3/hosts/${COMPUTER}/session-grant`) {
      return service === "host-token-refused"
        ? new Response(null, { status: 503 })
        : jsonResponse(200, {
            session_grant: `grant-${String(Date.now())}`,
            session_grant_expires_in: 3600,
          });
    }
    return undefined;
  }, {});
  const answering = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/api/v3/auth/refresh") {
      refreshAttempts += 1;
      if (holdRefresh) {
        holdRefresh = false;
        return new Promise<Response>((_resolve, reject) => {
          heldRefresh = reject;
        });
      }
    }
    const listed = url.pathname === "/api/v3/user/sessions";
    if (listed && sessionListAnswers > 0) {
      sessionListAnswers -= 1;
      return answering(input, init);
    }
    return service === "unreachable"
      ? Promise.reject(new TypeError("fetch failed"))
      : answering(input, init);
  };

  const env = createOwnEnvironmentAuthRuntime();
  const signInToken = jwtLivingFor(signInLifeMs, USER_ID);
  await env.runnerHost.tokenStore.signIn(
    { token: signInToken, refreshToken: `${signInToken}-refresh` },
    { id: USER_ID, email: "test@example.com", name: "Test User" },
  );
  env.runnerHost.setLocalHost({
    hostId: COMPUTER,
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-mock",
    pid: 1,
    systemHostName: "outage-mac",
    displayName: "outage-mac",
    availability: "available",
  });
  const starting = env.auth.start();
  // The identity checks of a start with the service away are retried on the clock.
  if (bootService !== "answering") await vi.advanceTimersByTimeAsync(MINUTE_MS);
  await starting;
  env.binding.runtime.start();
  await settle();

  if (bootService === "answering") {
    const minted = await env.runnerHost.hostTokens.obtain(
      USER_ID,
      COMPUTER,
      false,
      { signal: null, owner: null },
    );
    expect(minted.kind).toBe("ok");
    expect(env.runnerHost.hostTokens.current(USER_ID, COMPUTER)).not.toBeNull();
  }

  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: COMPUTER, kind: "local", teamOwned: false, route: "relay" },
    ],
    localHostId: COMPUTER,
    savedPick: COMPUTER,
    readyComputers: [COMPUTER],
  });
  await act(async () => {
    expect(await authority.activate(COMPUTER)).toEqual({ ok: true });
  });
  expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(COMPUTER);
  render(<AccessCheckNotice />);
  expect(screen.queryByTestId("access-check-notice")).toBeNull();

  return {
    env,
    transport,
    restoreFetch: () => {
      globalThis.fetch = answering;
      transport.restore();
    },
    signInToken,
    setService: (next) => {
      service = next;
    },
    refreshCalls: () => refreshCalls,
    refreshAttempts: () => refreshAttempts,
    answerNextSessionsList: () => {
      sessionListAnswers += 1;
    },
    refuseSignIn: (token) => {
      refusedSignIns.add(token);
    },
    knowSignInAs: (bearer, userId) => {
      signInOwners.set(bearer, userId);
    },
    holdNextRefresh: () => {
      holdRefresh = true;
    },
    failHeldRefresh: () => {
      heldRefresh?.(new TypeError("fetch failed"));
      heldRefresh = null;
    },
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("the access-check line while the sign-in service cannot be reached", () => {
  let harness: Harness | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    cleanup();
    harness?.env.dispose();
    harness?.restoreFetch();
    harness = null;
    useSelectionAuthorityStore.getState().reset();
    useHostDoorStateStore.setState({ byHost: new Map() });
    useAuthStore.getState().setSignedOut();
    vi.useRealTimers();
  });

  it("shows the line, and signs nobody out, once the clock passes the sign-in's renewal while the service is unreachable", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    harness.setService("unreachable");

    // Past the 20 minutes at which the 30-minute sign-in is renewed, and past
    // several of the retries that follow it.
    await advance(25 * MINUTE_MS);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(harness.env.auth.getCurrentSessionSnapshot().token).toBe(
      harness.signInToken,
    );
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);
  });

  it("takes the line away by itself when the service returns and the next renewal succeeds", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    harness.setService("unreachable");
    // Past the 30-minute sign-in's own expiry.
    await advance(40 * MINUTE_MS);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);

    harness.setService("answering");
    await advance(2 * MINUTE_MS);

    expect(screen.queryByTestId("access-check-notice")).toBeNull();
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("leaves a computer that cannot be used under its blocking state through the renewal's failing retries", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    harness.setService("unreachable");
    noteHostTokenRefusal(COMPUTER, "token-unavailable");

    await advance(25 * MINUTE_MS);

    expect(harness.refreshAttempts()).toBeGreaterThan(1);
    expect(hostDoorStateFor(COMPUTER)?.kind).toBe("token-unavailable");
    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });

  it("shows no line when a repair that renews a sign-in with hours left cannot reach the service", async () => {
    harness = await startSignedInHoldingToken(4 * 60 * MINUTE_MS, "answering");
    harness.setService("unreachable");
    harness.answerNextSessionsList();

    await expect(
      harness.env.auth.fetchUserSessions(new AbortController().signal),
    ).rejects.toThrow("Couldn't reach Traycer");

    expect(harness.refreshAttempts()).toBe(1);
    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });

  it("takes the line away when this window's sign-in renewal succeeds, though the computer's own renewal is left to another window", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    vi.spyOn(harness.env.runnerHost.hostTokens, "renew").mockReturnValue(
      new Promise(() => undefined),
    );
    harness.setService("unreachable");
    await advance(25 * MINUTE_MS);
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);

    harness.setService("answering");
    await advance(2 * MINUTE_MS);

    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });

  it("raises nothing for a renewal that fails after the live sign-in was replaced by another account's", async () => {
    harness = await startSignedInHoldingToken(5 * MINUTE_MS, "answering");
    const replacement = jwtLivingFor(5 * MINUTE_MS, OTHER_USER_ID);
    harness.refuseSignIn(harness.signInToken);
    harness.knowSignInAs(replacement, OTHER_USER_ID);
    harness.holdNextRefresh();

    const checking = harness.env.auth.revalidateCurrentContext();
    await vi.waitFor(() => expect(harness?.refreshAttempts()).toBe(1));
    await harness.env.auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: replacement,
      profile: {
        userId: OTHER_USER_ID,
        userName: "Other User",
        email: "other@example.com",
        avatarUrl: null,
      },
      contextMetadata: null,
      signedOutCause: null,
    });
    expect(harness.env.auth.getCurrentSessionSnapshot().token).toBe(
      replacement,
    );
    harness.setService("unreachable");
    harness.failHeldRefresh();
    await checking;

    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });

  it("shows no line for a session that is not confirmed, whose renewal nothing will retry", async () => {
    harness = await startSignedInHoldingToken(5 * MINUTE_MS, "unreachable");
    expect(useAuthStore.getState().status).toBe("unverified");
    harness.refuseSignIn(harness.signInToken);
    harness.setService("answering");
    harness.holdNextRefresh();

    const checking = harness.env.auth.revalidateCurrentContext();
    await vi.waitFor(() => expect(harness?.refreshAttempts()).toBe(1));
    expect(useAuthStore.getState().status).toBe("unverified");
    harness.failHeldRefresh();
    await checking;

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });

  it("shows the line once a blocking state is gone and the computer's own renewal answers delayed under the sign-in's failure, and keeps it until that renewal answers", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    let answerOwn: (renewal: HostTokenRenewal) => void = () => undefined;
    let answerNext: (renewal: HostTokenRenewal) => void = () => undefined;
    vi.spyOn(harness.env.runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(
        new Promise<HostTokenRenewal>((resolve) => {
          answerOwn = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<HostTokenRenewal>((resolve) => {
          answerNext = resolve;
        }),
      );
    // The sign-in is renewed; the computer's own renewal is left pending.
    await advance(21 * MINUTE_MS);
    expect(harness.refreshCalls()).toBe(1);
    noteHostTokenRefusal(COMPUTER, "token-unavailable");

    // Up to the next sign-in renewal, then its first failed attempt.
    harness.setService("unreachable");
    await advance(48 * MINUTE_MS);
    const attemptsBefore = harness.refreshAttempts();
    for (let step = 0; step < 300; step += 1) {
      if (harness.refreshAttempts() > attemptsBefore) break;
      await advance(1_000);
    }
    expect(harness.refreshAttempts()).toBe(attemptsBefore + 1);
    expect(hostDoorStateFor(COMPUTER)?.kind).toBe("token-unavailable");
    expect(screen.queryByTestId("access-check-notice")).toBeNull();

    // The computer admits a connection on the held token: the state goes.
    const release = appHostDoorObserver(COMPUTER).admitted();
    expect(hostDoorStateFor(COMPUTER)).toBeNull();
    const attemptsAtAdmission = harness.refreshAttempts();

    // Its own renewal answers delayed before any retry of the sign-in.
    await act(async () => {
      answerOwn({ kind: "renewed", delayed: [COMPUTER] });
      await Promise.resolve();
    });
    expect(harness.refreshAttempts()).toBe(attemptsAtAdmission);
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);

    // The service returns and the sign-in is renewed: its own delay holds.
    harness.setService("answering");
    await advance(2 * MINUTE_MS);
    expect(harness.refreshCalls()).toBe(2);
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);

    await act(async () => {
      answerNext({ kind: "renewed", delayed: [] });
      await Promise.resolve();
    });
    expect(screen.queryByTestId("access-check-notice")).toBeNull();
    release();
  });

  it("control: shows the line while only the computer's host token is refused, and takes it away once it is granted again", async () => {
    harness = await startSignedInHoldingToken(THIRTY_MINUTES_MS, "answering");
    harness.setService("host-token-refused");

    await advance(25 * MINUTE_MS);

    expect(harness.refreshCalls()).toBeGreaterThan(0);
    expect(screen.getByTestId("access-check-notice").textContent).toBe(NOTICE);
    expect(useAuthStore.getState().status).toBe("signed-in");

    // The renewal the rotated sign-in schedules, 50 minutes after the first.
    harness.setService("answering");
    await advance(50 * MINUTE_MS);
    expect(screen.queryByTestId("access-check-notice")).toBeNull();
  });
});
