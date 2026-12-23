import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import {
  createReleasedHostMemory,
  type HostInstance,
  type InvitationMark,
  type ReleasedHostMemory,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { HostTokenTable } from "@traycer-clients/shared/auth/host-token-store";
import type { HostPidMetadata } from "../pid-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../config";

// A released personal computer, with no app running: the install probe is the
// client. The host refuses the host-only token the way a level-2 release does
// and admits the sign-in. Authn is the stubbed `fetch`; the socket factory
// never dials.

// The person this case signs in as, one no earlier case used: the process-scope
// judge of a sign-in is kept per person.
let USER_ID = nextCasePerson().userId;
const HOST_ID = "11111111-1111-4111-8111-111111111111";
const HOST_TOKEN = "host-only-token";
const SIGN_IN = "person-sign-in";
const HOST_CREDENTIAL = "provisioned-host-credential";

/** What authn mints and what the host answers; neither reads the host's row. */
type Scenario =
  | "personal"
  | "missing"
  | "current-probe"
  | "current-token"
  | "owner-sign-in"
  | "registering";

const harness = vi.hoisted(() => {
  class ScriptSocket {
    onopen: ((event: { readonly type: "open" }) => void) | null = null;
    onmessage:
      | ((event: { readonly type: "text"; readonly data: string }) => void)
      | null = null;
    onerror: ((event: { readonly type: "error" }) => void) | null = null;
    onclose:
      | ((event: {
          readonly code: number;
          readonly reason: string;
          readonly wasClean: boolean;
        }) => void)
      | null = null;
    readonly textSent: string[] = [];

    send(data: string | Uint8Array): void {
      if (typeof data !== "string") return;
      this.textSent.push(data);
      harness.wake();
    }

    close(_code: number, _reason: string): void {}

    fireOpen(): void {
      this.onopen?.({ type: "open" });
    }

    fireText(frame: unknown): void {
      this.onmessage?.({ type: "text", data: JSON.stringify(frame) });
    }
  }

  const sockets: ScriptSocket[] = [];
  const listeners = new Set<() => void>();
  const state: {
    ownership: Scenario;
    table: HostTokenTable;
    hostRowReads: string[];
    registrationSettled: boolean;
    sessionGrantRequests: number;
  } = {
    ownership: "personal",
    table: new Map(),
    hostRowReads: [],
    registrationSettled: false,
    sessionGrantRequests: 0,
  };

  function wake(): void {
    const pending = Array.from(listeners);
    listeners.clear();
    for (const listener of pending) listener();
  }

  return { ScriptSocket, sockets, listeners, state, wake };
});

const releasedMemory = vi.hoisted(() => {
  let current: ReleasedHostMemory | undefined;
  return {
    install(memory: ReleasedHostMemory): void {
      current = memory;
    },
    read(): ReleasedHostMemory {
      if (current === undefined) {
        throw new Error("released host memory is not installed");
      }
      return current;
    },
  };
});

vi.mock(
  "@traycer-clients/shared/host-transport/released-sign-on",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/released-sign-on")
      >();
    return {
      ...actual,
      processReleasedHosts: {
        currentInstance: (hostId: string): HostInstance =>
          releasedMemory.read().currentInstance(hostId),
        isCurrent: (instance: HostInstance): boolean =>
          releasedMemory.read().isCurrent(instance),
        observeInstance: (hostId: string, observed: string): void => {
          releasedMemory.read().observeInstance(hostId, observed);
        },
        opensReleasedWay: (userId: string, hostId: string): boolean =>
          releasedMemory.read().opensReleasedWay(userId, hostId),
        namedReason: (hostId: string): boolean =>
          releasedMemory.read().namedReason(hostId),
        signInAdmitted: (userId: string, instance: HostInstance): void => {
          releasedMemory.read().signInAdmitted(userId, instance);
        },
        hostTokenAdmitted: (instance: HostInstance): void => {
          releasedMemory.read().hostTokenAdmitted(instance);
        },
        refusedNamingReason: (
          instance: HostInstance,
          invitation: boolean,
        ): void => {
          releasedMemory.read().refusedNamingReason(instance, invitation);
        },
        invitationHeard: (instance: HostInstance): InvitationMark =>
          releasedMemory.read().invitationHeard(instance),
        invitationWithdrawn: (mark: InvitationMark): boolean =>
          releasedMemory.read().invitationWithdrawn(mark),
        declineProbe: (userId: string, instance: HostInstance): void => {
          releasedMemory.read().declineProbe(userId, instance);
        },
        probeDeclined: (userId: string, hostId: string): boolean =>
          releasedMemory.read().probeDeclined(userId, hostId),
        invitedSignInPending: (hostId: string): boolean =>
          releasedMemory.read().invitedSignInPending(hostId),
        invitedSignInWritten: (instance: HostInstance): void => {
          releasedMemory.read().invitedSignInWritten(instance);
        },
        invitedSignInAnswered: (instance: HostInstance): void => {
          releasedMemory.read().invitedSignInAnswered(instance);
        },
        forgetAll: (): void => {
          releasedMemory.read().forgetAll();
        },
      } satisfies ReleasedHostMemory,
    };
  },
);

vi.mock("../../../../shared/host-transport/whatwg-stream-ws-factory", () => {
  const factory = () => ({
    create: () => {
      const socket = new harness.ScriptSocket();
      harness.sockets.push(socket);
      queueMicrotask(() => harness.wake());
      return socket;
    },
  });
  return {
    createWhatwgStreamWebSocketFactory: factory,
    createWhatwgStreamWebSocketFactoryWith: () => factory(),
  };
});

vi.mock("../pid-metadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: async (): Promise<HostPidMetadata> => ({
      pid: 4242,
      hostId: HOST_ID,
      version: "0.0.0-released",
      websocketUrl: "ws://127.0.0.1:9/rpc",
      startedAt: "2026-11-20T12:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    }),
  };
});

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createCliCredentialsStore: () => ({ dispose: () => undefined }),
    createStoreBackedRevalidator: () => ({
      revalidateCurrentContext: async () => "rotated" as const,
      adoptStoredSignIn: async () => undefined,
    }),
  };
});

vi.mock(
  "@traycer-clients/shared/auth/host-token-file",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/auth/host-token-file")
      >();
    return {
      ...actual,
      ...(
        await import("../../internal/__tests__/host-token-file-test-support")
      ).hostTokenFileOver({
        load: async () => harness.state.table,
        update: async (change: (table: HostTokenTable) => HostTokenTable) => {
          harness.state.table = change(harness.state.table);
          return harness.state.table;
        },
      }),
    };
  },
);
vi.mock("@traycer/protocol/config/credentials", async (importOriginal) =>
  (
    await import("../../internal/__tests__/host-token-file-test-support")
  ).credentialsHolding(
    await importOriginal<
      typeof import("@traycer/protocol/config/credentials")
    >(),
    () => USER_ID,
  ),
);

import {
  provisionInstalledHostCredential,
  type HostCredentialProvisionOutcome,
} from "../credential-provisioning";
import { formatCredentialProvisionNote } from "../install-auth";
import { noopLogger } from "../../logger";
import { nextCasePerson } from "../../internal/__tests__/case-person-test-support";

function readObject(raw: string): Record<string, unknown> | null {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const frame: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    frame[key] = entry;
  }
  return frame;
}

function openOf(
  socket: InstanceType<typeof harness.ScriptSocket>,
): { readonly token: string; readonly manifest: unknown } | null {
  for (const raw of socket.textSent) {
    const frame = readObject(raw);
    if (frame === null || frame.kind !== "open") continue;
    if (typeof frame.token !== "string") continue;
    return { token: frame.token, manifest: frame.manifest };
  }
  return null;
}

function openTokens(): string[] {
  const tokens: string[] = [];
  for (const socket of harness.sockets) {
    const open = openOf(socket);
    if (open !== null) tokens.push(open.token);
  }
  return tokens;
}

function provisionFrames(): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  for (const socket of harness.sockets) {
    for (const raw of socket.textSent) {
      const frame = readObject(raw);
      if (frame !== null && frame.kind === "hostCredentialProvision") {
        frames.push(frame);
      }
    }
  }
  return frames;
}

function releasedRefusal(): {
  readonly kind: "fatalError";
  readonly details: {
    readonly code: "UNAUTHORIZED";
    readonly reason: string;
    readonly incompatibleMethods: null;
    readonly upgradeGuidance: null;
  };
} {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "released-host-token-refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function namedRefusal(): {
  readonly kind: "fatalError";
  readonly details: {
    readonly code: "UNAUTHORIZED";
    readonly reason: string;
    readonly doorReason: "not_admitted";
    readonly retryable: false;
    readonly incompatibleMethods: null;
    readonly upgradeGuidance: null;
  };
} {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "current-host-refusal",
      doorReason: "not_admitted",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function doorRefusal(
  doorReason: string,
  retryable: boolean,
): {
  readonly kind: "fatalError";
  readonly details: {
    readonly code: "UNAUTHORIZED";
    readonly reason: string;
    readonly doorReason: string;
    readonly retryable: boolean;
    readonly incompatibleMethods: null;
    readonly upgradeGuidance: null;
  };
} {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "The computer is enrolling this sign-in",
      doorReason,
      retryable,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    async (
      input: RequestInfo | URL,
      init: RequestInit | undefined,
    ): Promise<Response> => {
      const url = new URL(requestUrl(input));
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/v3/hosts" && method === "GET") {
        // Nothing on this machine's doors reads the host's row. A read that
        // happened would never be answered, as when authn is silent.
        harness.state.hostRowReads.push(url.pathname);
        return new Promise<Response>(() => undefined);
      }
      if (method === "POST" && url.pathname.endsWith("/session-grant")) {
        harness.state.sessionGrantRequests += 1;
        if (
          harness.state.ownership === "missing" ||
          harness.state.ownership === "current-probe" ||
          harness.state.ownership === "owner-sign-in" ||
          (harness.state.ownership === "registering" &&
            !harness.state.registrationSettled)
        ) {
          return jsonResponse({ message: "missing" }, 404);
        }
        return jsonResponse(
          {
            session_grant: HOST_TOKEN,
            session_grant_expires_in: 300,
          },
          200,
        );
      }
      if (method === "POST" && url.pathname === "/api/v3/hosts/token") {
        return jsonResponse(
          {
            token: HOST_CREDENTIAL,
            refreshToken: "provisioned-host-refresh",
            familyId: "family-1",
            hostId: HOST_ID,
            expiresIn: 900,
            provisionedAt: "2026-07-08T12:00:00.123Z",
          },
          200,
        );
      }
      return jsonResponse({ url: url.toString() }, 500);
    },
  );
}

function waitForWork(stop: { current: boolean }): Promise<void> {
  if (stop.current) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      harness.listeners.delete(finish);
      resolve();
    };
    harness.listeners.add(finish);
    if (stop.current) finish();
  });
}

/** Answers each dial the probe opens. The sign-in is admitted only by a released host. */
async function answerReleasedHost(
  ownership: Scenario,
  stop: { current: boolean },
): Promise<void> {
  const answered = new Set<InstanceType<typeof harness.ScriptSocket>>();
  let signInAcks = 0;
  while (!stop.current) {
    const pending = harness.sockets.filter((socket) => !answered.has(socket));
    if (pending.length === 0) {
      await waitForWork(stop);
      continue;
    }
    let waiting = false;
    for (const socket of pending) {
      if (socket.textSent.length === 0) socket.fireOpen();
      const open = openOf(socket);
      if (open === null) {
        waiting = true;
        continue;
      }
      answered.add(socket);
      const admitsSignIn = ownership === "personal" || ownership === "missing";
      if (ownership === "owner-sign-in" && open.token === NO_HOST_TOKEN_PROBE) {
        socket.fireText(doorRefusal("owner_sign_in", false));
        continue;
      }
      if (ownership === "owner-sign-in" && open.token === SIGN_IN) {
        socket.fireText(doorRefusal("not_admitted", false));
        continue;
      }
      if (open.token === SIGN_IN && admitsSignIn) {
        signInAcks += 1;
        socket.fireText({
          kind: "openAck",
          manifest: open.manifest,
          capabilities: ["hostCredentialProvision"],
          hostCredentialState: signInAcks === 1 ? "missing" : "active",
        });
        continue;
      }
      // A current host names its refusal of whatever it is handed, the
      // probe's placeholder included, so it never reaches the sign-in.
      if (ownership === "current-probe" || ownership === "current-token") {
        socket.fireText(namedRefusal());
        continue;
      }
      socket.fireText(releasedRefusal());
    }
    if (waiting) await waitForWork(stop);
  }
}

async function probe(
  ownership: Scenario,
  deadlineMs: number,
): Promise<HostCredentialProvisionOutcome> {
  harness.state.ownership = ownership;
  const stop = { current: false };
  const answering = answerReleasedHost(ownership, stop);
  try {
    return await provisionInstalledHostCredential({
      environment: "dev",
      auth: {
        token: SIGN_IN,
        authnBaseUrl: config.authnBaseUrl,
        userId: USER_ID,
      },
      deadlineMs,
      progress: () => undefined,
      logger: noopLogger,
    });
  } finally {
    stop.current = true;
    harness.wake();
    await answering;
  }
}

beforeEach(() => {
  USER_ID = nextCasePerson().userId;
  releasedMemory.install(createReleasedHostMemory());
  harness.sockets.splice(0);
  harness.listeners.clear();
  harness.state.table = new Map();
  harness.state.ownership = "personal";
  harness.state.registrationSettled = false;
  harness.state.sessionGrantRequests = 0;
  harness.state.hostRowReads = [];
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CLI credential probe against a released host", () => {
  it("ends on the first 404 after owner_sign_in with today's authorization note", async () => {
    const outcome = await probe("owner-sign-in", 20_000);

    expect(outcome).toEqual({ kind: "mint-unavailable" });
    expect(openTokens()).toEqual([NO_HOST_TOKEN_PROBE, SIGN_IN]);
    expect(harness.state.hostRowReads).toEqual([]);
    expect(provisionFrames()).toEqual([]);
  }, 30_000);

  it("keeps probing through registering, then admits with a fresh grant", async () => {
    harness.state.ownership = "registering";
    const stop = { current: false };
    const answered = new Set<InstanceType<typeof harness.ScriptSocket>>();
    let probeAnswers = 0;
    const answerRegistration = async (): Promise<void> => {
      while (!stop.current) {
        const pending = harness.sockets.filter(
          (socket) => !answered.has(socket),
        );
        if (pending.length === 0) {
          await waitForWork(stop);
          continue;
        }
        let waiting = false;
        for (const socket of pending) {
          if (socket.textSent.length === 0) socket.fireOpen();
          const open = openOf(socket);
          if (open === null) {
            waiting = true;
            continue;
          }
          answered.add(socket);
          if (open.token === NO_HOST_TOKEN_PROBE && probeAnswers === 0) {
            probeAnswers += 1;
            socket.fireText(doorRefusal("registering", true));
          } else if (open.token === NO_HOST_TOKEN_PROBE) {
            probeAnswers += 1;
            harness.state.registrationSettled = true;
            socket.fireText(doorRefusal("owner_sign_in", false));
          } else {
            socket.fireText({
              kind: "openAck",
              manifest: open.manifest,
              capabilities: ["hostCredentialProvision"],
              hostCredentialState: "active",
            });
          }
        }
        if (waiting) await waitForWork(stop);
      }
    };
    const answering = answerRegistration();
    try {
      const outcome = await provisionInstalledHostCredential({
        environment: "dev",
        auth: {
          token: SIGN_IN,
          authnBaseUrl: config.authnBaseUrl,
          userId: USER_ID,
        },
        deadlineMs: 20_000,
        progress: () => undefined,
        logger: noopLogger,
      });

      expect(outcome).toEqual({ kind: "active", minted: false });
      expect(openTokens()).toEqual([
        NO_HOST_TOKEN_PROBE,
        NO_HOST_TOKEN_PROBE,
        NO_HOST_TOKEN_PROBE,
        HOST_TOKEN,
      ]);
      expect(probeAnswers).toBe(3);
      expect(harness.state.hostRowReads).toEqual([]);
    } finally {
      stop.current = true;
      harness.wake();
      await answering;
    }
  }, 30_000);

  it("keeps registering probes inside the 30-second deadline without minting again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    harness.state.ownership = "registering";
    const stop = { current: false };
    const answered = new Set<InstanceType<typeof harness.ScriptSocket>>();
    const answerRegistration = async (): Promise<void> => {
      while (!stop.current) {
        const pending = harness.sockets.filter(
          (socket) => !answered.has(socket),
        );
        if (pending.length === 0) {
          await waitForWork(stop);
          continue;
        }
        let waiting = false;
        for (const socket of pending) {
          if (socket.textSent.length === 0) socket.fireOpen();
          const open = openOf(socket);
          if (open === null) {
            waiting = true;
            continue;
          }
          answered.add(socket);
          socket.fireText(doorRefusal("registering", true));
        }
        if (waiting) await waitForWork(stop);
      }
    };
    const answering = answerRegistration();
    try {
      const outcome = await provisionInstalledHostCredential({
        environment: "dev",
        auth: {
          token: SIGN_IN,
          authnBaseUrl: config.authnBaseUrl,
          userId: USER_ID,
        },
        deadlineMs: 30_000,
        progress: () => undefined,
        logger: noopLogger,
      });

      expect(outcome).toEqual({ kind: "mint-unavailable" });
      expect(formatCredentialProvisionNote(outcome)).toBe(
        "host authorization not confirmed (the authorization did not complete) - run `traycer host doctor` to see how to fix it",
      );
      expect(harness.state.sessionGrantRequests).toBe(1);
      expect(openTokens().length).toBeGreaterThan(1);
      expect(openTokens().every((token) => token === NO_HOST_TOKEN_PROBE)).toBe(
        true,
      );
    } finally {
      stop.current = true;
      harness.wake();
      await answering;
      vi.useRealTimers();
    }
  }, 45_000);

  it("probes the first dial sequence without waiting for the mint, then signs in after the bare refusal; the next sequence opens with the host-only token that mint bought, and signs in only after the released host refuses it bare", async () => {
    const outcome = await probe("personal", 20_000);
    expect(outcome).toEqual({ kind: "active", minted: true });
    // Sequence 1 holds no token, so it goes at once with the probe while the
    // mint runs in the background. The sequence's sign-in is admitted (`missing`),
    // and the 750 ms push drain that follows lets the mint land. Sequence 2
    // therefore opens with the held token, which this released host refuses as
    // it would any host-only token; that refusal is its own, so the sign-in follows.
    expect(openTokens()).toEqual([
      NO_HOST_TOKEN_PROBE,
      SIGN_IN,
      HOST_TOKEN,
      SIGN_IN,
    ]);
    expect(harness.state.hostRowReads).toEqual([]);
    expect(provisionFrames()).toEqual([
      {
        kind: "hostCredentialProvision",
        token: HOST_CREDENTIAL,
        refreshToken: "provisioned-host-refresh",
        familyId: "family-1",
        provisionedAt: "2026-07-08T12:00:00.123Z",
      },
    ]);
  }, 30_000);

  it("opens with the probe, then the sign-in after its bare refusal, when authn has no row, and still sends hostCredentialProvision", async () => {
    const outcome = await probe("missing", 20_000);
    const tokens = openTokens();
    expect(outcome).toEqual({ kind: "active", minted: true });
    expect(tokens.length).toBeGreaterThanOrEqual(2);
    expect(tokens.length % 2).toBe(0);
    tokens.forEach((token, index) => {
      expect(token).toBe(index % 2 === 0 ? NO_HOST_TOKEN_PROBE : SIGN_IN);
    });
    expect(harness.state.hostRowReads).toEqual([]);
    expect(provisionFrames()).toHaveLength(1);
  }, 30_000);

  it("opens the probe, then the host-only token twice, and never the sign-in, when a current host names its refusal of each", async () => {
    const outcome = await probe("current-token", 8_000);
    // The probe goes at once while the mint runs; the host names its refusal
    // of it, so no sign-in follows and the next open carries the token the
    // mint bought. Its refusal takes the one fresh-token recovery, which opens
    // again with a host-only token; a second refusal is final.
    expect(openTokens()).toEqual([NO_HOST_TOKEN_PROBE, HOST_TOKEN, HOST_TOKEN]);
    expect(outcome).toEqual({
      kind: "error",
      message:
        "the host closed the connection before authorization was confirmed",
    });
    expect(harness.state.hostRowReads).toEqual([]);
    expect(provisionFrames()).toEqual([]);
  }, 15_000);

  it("never opens with the sign-in when a current host names its refusal of the probe, and ends on the 404", async () => {
    const outcome = await probe("current-probe", 20_000);
    const tokens = openTokens();
    expect(outcome).toEqual({ kind: "mint-unavailable" });
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((token) => token === NO_HOST_TOKEN_PROBE)).toBe(true);
    expect(harness.state.hostRowReads).toEqual([]);
    expect(provisionFrames()).toEqual([]);
  }, 30_000);
});
