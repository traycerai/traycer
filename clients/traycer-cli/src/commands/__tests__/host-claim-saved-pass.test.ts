import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { createHostTokenFilePersistence } from "@traycer-clients/shared/auth/host-token-file";
import { createHostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import {
  hostTokenSessionKey,
  type HostTokenTable,
} from "@traycer-clients/shared/auth/host-token-store";
import type { IWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-factory";
import type { StreamWebSocketMessageEvent } from "@traycer/protocol/host-transport/stream-websocket";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "@traycer/protocol/host-transport/websocket";
import { config } from "../../config";
import { buildConfigEnvSetCommand } from "../config-env-set";
import { buildHostClaimCommand } from "../host-claim";
import { forgetCliTeamHostToken } from "../../internal/cli-host-tokens";
import type { CommandContext } from "../../runner/runner";
import {
  cliCredentialsPath,
  hostEnrollmentRecordPath,
  hostPidMetadataPath,
} from "../../store/paths";
import { CLI_CLIENT_IDENTITY } from "../../cli-version";
import { completeCredentialsReserve } from "../../internal/__tests__/credentials-reserve-test-support";
import { nextCasePerson } from "../../internal/__tests__/case-person-test-support";
import {
  removeStoredSignIn,
  seedStoredSignIn,
} from "../../__tests__/support/stored-sign-in";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const HOST_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_HOST_ID = "22222222-2222-4222-8222-222222222222";
const SAVED_WRITE_HOST_ID = "33333333-3333-4333-8333-333333333333";
const TEAM_ID = "team-claim";
const ENVIRONMENT_ID = "environment-claim";
const AUTHN_URL = "https://authn.test";
const HOST_URL = "ws://127.0.0.1:19001/rpc";
const REPLACEMENT_URL = "ws://127.0.0.1:19002/rpc";
const REPLACEMENT_STREAM_URL = "ws://127.0.0.1:19002/stream";
const PROMPT_RESTART_URL = "ws://127.0.0.1:19003/rpc";

function unsignedHostPass(payload: Readonly<Record<string, unknown>>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" }),
  ).toString("base64url");
  const claims = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${claims}.`;
}

const OLD_PASS = unsignedHostPass({
  hostId: HOST_ID,
  team: { id: TEAM_ID, role: "editor", accessRevision: 1 },
  sharingGeneration: 1,
  iat: 1_700_000_000,
});
const OLD_PERSONAL_PASS = unsignedHostPass({
  hostId: HOST_ID,
  sharingGeneration: 1,
  iat: 1_700_000_000,
});
const CURRENT_TEAM_PASS = unsignedHostPass({
  hostId: HOST_ID,
  team: { id: TEAM_ID, role: "editor", accessRevision: 1 },
  sharingGeneration: 2,
  iat: 1_700_000_002,
});
const RETURNED_PERSONAL_PASS = unsignedHostPass({
  hostId: HOST_ID,
  sharingGeneration: 3,
  iat: 1_700_000_003,
});
const OTHER_PASS = unsignedHostPass({
  hostId: OTHER_HOST_ID,
  team: { id: TEAM_ID, role: "editor", accessRevision: 1 },
  sharingGeneration: 1,
  iat: 1_700_000_000,
});
const LATER_TEAM_PASS = unsignedHostPass({
  hostId: HOST_ID,
  team: { id: TEAM_ID, role: "editor", accessRevision: 1 },
  sharingGeneration: 3,
  iat: 1_700_000_003,
});
const NEW_PASS = unsignedHostPass({
  hostId: HOST_ID,
  sharingGeneration: 2,
  iat: 1_700_000_001,
});
const WAIT = { timeout: 2_000, interval: 10 };
const originalStdinIsTTY = Object.getOwnPropertyDescriptor(
  process.stdin,
  "isTTY",
);

type ClaimMode = "confirmed" | "not-confirmed";

const harness = vi.hoisted(() => {
  class ScriptSocket {
    onopen: ((event: WebSocketOpenEvent) => void) | null = null;
    onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
    onerror: ((event: WebSocketErrorEvent) => void) | null = null;
    onclose: ((event: WebSocketCloseEvent) => void) | null = null;
    readonly textSent: string[] = [];
    readonly kind: "unary" | "stream";
    openToken: unknown = null;
    private readonly waiters: Array<{
      readonly matches: (frame: Record<string, unknown>) => boolean;
      readonly resolve: (frame: Record<string, unknown>) => void;
    }> = [];

    readonly websocketUrl: string;

    constructor(kind: "unary" | "stream", websocketUrl: string) {
      this.kind = kind;
      this.websocketUrl = websocketUrl;
      queueMicrotask(() => this.onopen?.({ type: "open" }));
    }

    send(data: string | Uint8Array): void {
      if (typeof data !== "string") return;
      this.textSent.push(data);
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (typeof parsed !== "object" || parsed === null) return;
      const frame = parsed as Record<string, unknown>;
      const waiting = this.waiters.splice(0);
      for (const waiter of waiting) {
        if (waiter.matches(frame)) waiter.resolve(frame);
        else this.waiters.push(waiter);
      }
      queueMicrotask(() => harness.respond(this, frame));
    }

    close(_code: number, _reason: string): void {}

    fireFrame(frame: unknown): void {
      this.onmessage?.({ type: "text", data: JSON.stringify(frame) });
    }

    waitForFrame(
      matches: (frame: Record<string, unknown>) => boolean,
    ): Promise<Record<string, unknown>> {
      for (const raw of this.textSent) {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) continue;
        const frame = parsed as Record<string, unknown>;
        if (matches(frame)) return Promise.resolve(frame);
      }
      return new Promise((resolve) => {
        this.waiters.push({ matches, resolve });
      });
    }
  }

  const sockets: ScriptSocket[] = [];
  const localSockets = new Set<object>();
  const state: {
    mode: ClaimMode;
    released: boolean;
    offline: boolean;
    holdSignInAck: boolean;
    signIn: string;
    userId: string;
    sharingGeneration: number | null;
    releaseSavedPass: {
      readonly userId: string;
      readonly token: string;
    } | null;
    readonly opened: Array<{ readonly kind: string; readonly token: unknown }>;
    readonly openedFrames: Array<{
      readonly kind: string;
      readonly token: unknown;
      readonly frame: Record<string, unknown>;
      readonly websocketUrl: string;
      readonly released: boolean;
    }>;
    readonly requestedMethods: string[];
    rejectedPredatingPass: boolean;
    rejectOldPassBeforeRelease: boolean;
    sessionGrantRequests: number;
    sessionGrantRequestsAfterRefusal: number;
    sessionGrantRequestsAfterRefusalBeforeRelease: number;
    claimTenureSequence: boolean;
    requireTeamPassForClaimRpc: boolean;
    releaseStatus: 204 | 503;
    /** The generation the cloud's row names; null when it names none. */
    rowGeneration: number | null;
    /** The computer answers its binding read as the claimant's own. */
    computerServesClaimant: boolean;
    /** This person's other claim takes the computer before the release lands. */
    otherClaimTakesIt: boolean;
    refuseOutgoingWake: boolean;
    readonly requestedTokens: Array<{
      readonly method: string;
      readonly token: unknown;
    }>;
    readonly lifecycleEvents: string[];
    onPrompt: (() => Promise<void>) | null;
  } = {
    mode: "confirmed",
    released: false,
    offline: false,
    holdSignInAck: false,
    signIn: "",
    userId: "",
    sharingGeneration: 1,
    releaseSavedPass: null,
    opened: [],
    openedFrames: [],
    requestedMethods: [],
    rejectedPredatingPass: false,
    rejectOldPassBeforeRelease: false,
    sessionGrantRequests: 0,
    sessionGrantRequestsAfterRefusal: 0,
    sessionGrantRequestsAfterRefusalBeforeRelease: 0,
    claimTenureSequence: false,
    requireTeamPassForClaimRpc: false,
    releaseStatus: 204,
    rowGeneration: null,
    computerServesClaimant: false,
    otherClaimTakesIt: false,
    refuseOutgoingWake: false,
    requestedTokens: [],
    lifecycleEvents: [],
    onPrompt: null,
  };

  return {
    ScriptSocket,
    sockets,
    localSockets,
    state,
    respond(socket: ScriptSocket, frame: Record<string, unknown>): void {
      if (frame.kind === "open") {
        socket.openToken = frame.token;
        state.opened.push({ kind: socket.kind, token: frame.token });
        state.openedFrames.push({
          kind: socket.kind,
          token: frame.token,
          frame,
          websocketUrl: socket.websocketUrl,
          released: state.released,
        });
        if (frame.token === NO_HOST_TOKEN_PROBE)
          state.lifecycleEvents.push(
            state.released
              ? "owner-probe-after-release"
              : "owner-probe-before-release",
          );
        if (
          socket.kind === "stream" &&
          socket.websocketUrl === REPLACEMENT_STREAM_URL &&
          state.released
        )
          state.lifecycleEvents.push("replacement-confirmation");
        if (
          socket.kind === "unary" &&
          frame.token === NO_HOST_TOKEN_PROBE &&
          state.refuseOutgoingWake
        ) {
          state.lifecycleEvents.push("outgoing-wake-refused");
          socket.fireFrame(
            doorRefusal(
              "not_admitted",
              "Host does not accept the local wake probe",
            ),
          );
          return;
        }
        if (socket.kind === "stream" && state.released) {
          if (frame.token === NO_HOST_TOKEN_PROBE) {
            socket.fireFrame(
              doorRefusal(
                "owner_sign_in",
                "The computer invites its owner's sign-in.",
              ),
            );
            return;
          }
          if (frame.token === OLD_PASS) {
            state.rejectedPredatingPass = true;
            socket.fireFrame(
              doorRefusal(
                "not_admitted",
                "Host-only token predates this host's current ownership",
              ),
            );
            return;
          }
          if (frame.token === state.signIn) {
            if (state.holdSignInAck) return;
            socket.fireFrame({
              kind: "openAck",
              manifest: frame.manifest,
              capabilities: [],
              hostCredentialState:
                state.mode === "confirmed" ? "active" : "missing",
            });
            return;
          }
        }
        if (
          socket.kind === "unary" &&
          state.released &&
          state.offline &&
          frame.token === NO_HOST_TOKEN_PROBE
        ) {
          socket.fireFrame({
            details: {
              code: "UNAUTHORIZED",
              doorReason: "not_provisioned",
              reason:
                "Host is not provisioned - run `traycer login` on the host machine to authorize it",
              retryable: false,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
            kind: "fatalError",
          });
          return;
        }
        if (
          socket.kind === "unary" &&
          state.released &&
          frame.token === OLD_PASS
        ) {
          state.rejectedPredatingPass = true;
          socket.fireFrame(
            doorRefusal(
              "not_admitted",
              "Host-only token predates this host's current ownership",
            ),
          );
          return;
        }
        if (
          socket.kind === "unary" &&
          state.rejectOldPassBeforeRelease &&
          frame.token === OLD_PERSONAL_PASS
        ) {
          state.rejectedPredatingPass = true;
          socket.fireFrame(
            doorRefusal(
              "not_admitted",
              "Host-only token predates this host's current ownership",
            ),
          );
          return;
        }
        socket.fireFrame({
          kind: "openAck",
          manifest: frame.manifest,
          optionalManifest: frame.optionalManifest,
          capabilities: [],
        });
        return;
      }
      if (frame.kind !== "request") return;
      const method = frame.method;
      if (typeof method !== "string") return;
      state.requestedMethods.push(method);
      state.requestedTokens.push({ method, token: socket.openToken });
      if (
        state.requireTeamPassForClaimRpc &&
        !state.released &&
        (method === "environment.host.read" ||
          method === "environment.previewLocalFacts") &&
        socket.openToken !== CURRENT_TEAM_PASS
      ) {
        socket.fireFrame(
          doorRefusal(
            "not_admitted",
            "The current team pass is required while the team owns this computer",
          ),
        );
        return;
      }
      const result = rpcResult(method);
      socket.fireFrame({
        kind: "response",
        requestId: frame.requestId,
        method,
        schemaVersion: frame.schemaVersion,
        result,
        error: null,
      });
    },
  };
});

vi.mock(
  "../../../../shared/host-transport/whatwg-ws-factory",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/whatwg-ws-factory")
      >();
    return {
      ...actual,
      createWhatwgWebSocketFactory: () => ({
        create: (websocketUrl: string) => {
          const socket = new harness.ScriptSocket("unary", websocketUrl);
          harness.sockets.push(socket);
          return socket;
        },
      }),
    };
  },
);

vi.mock("node:readline/promises", () => ({
  createInterface: () => ({
    question: async (): Promise<string> => {
      await harness.state.onPrompt?.();
      return "yes";
    },
    close: (): void => undefined,
  }),
}));

vi.mock(
  "../../../../shared/host-transport/whatwg-stream-ws-factory",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/whatwg-stream-ws-factory")
      >();
    return {
      ...actual,
      createWhatwgStreamWebSocketFactory: () => ({
        create: (websocketUrl: string) => {
          const socket = new harness.ScriptSocket("stream", websocketUrl);
          harness.sockets.push(socket);
          return socket;
        },
      }),
    };
  },
);

vi.mock("../../internal/cli-websocket", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/cli-websocket")>();
  const { scriptedLocalWebSocketFactories } =
    await import("../../__tests__/support/scripted-local-websocket-factories");
  return {
    ...actual,
    ...scriptedLocalWebSocketFactories,
    createCliWebSocketFactory: (): IWebSocketFactory => {
      const scripted =
        scriptedLocalWebSocketFactories.createCliWebSocketFactory();
      return {
        create: (url, priority) => {
          const socket = scripted.create(url, priority);
          harness.localSockets.add(socket);
          return socket;
        },
      };
    },
  };
});

function doorRefusal(
  doorReason: "owner_sign_in" | "not_admitted",
  reason: string,
): Record<string, unknown> {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason,
      doorReason,
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function rpcResult(method: string): unknown {
  switch (method) {
    case "environment.host.read":
      if (harness.state.computerServesClaimant)
        return {
          hostId: HOST_ID,
          environment: {
            environmentId: "environment-personal",
            ownerKind: "user",
            ownerId: harness.state.userId,
            roomId: "room-personal",
            label: "Personal",
          },
          explicit: false,
          enrolledByUserId: null,
          canUnbind: false,
          sharingGeneration: harness.state.rowGeneration,
        };
      return {
        hostId: HOST_ID,
        environment: {
          environmentId: ENVIRONMENT_ID,
          ownerKind: "organization",
          ownerId: TEAM_ID,
          roomId: "room-claim",
          label: "Claim",
        },
        explicit: true,
        enrolledByUserId: "",
        canUnbind: true,
        sharingGeneration: harness.state.sharingGeneration,
      };
    case "environment.previewLocalFacts":
      return { activeTurns: 0, terminals: 0 };
    case "config.env.set":
      return { key: "CLAIM_REGRESSION", value: "works" };
    case "host.status":
      return {
        ready: true,
        hostVersion: "1.5.4",
        protocolVersion: { major: 1, minor: 0 },
      };
    default:
      throw new Error(`Unexpected host RPC method ${method}`);
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-traycer-user-record-version": "2.0",
    },
  });
}

function acceptedIdentity(): Response {
  return jsonResponse(
    {
      user: {
        id: harness.state.userId,
        name: "Test User",
        providerId: "provider-test",
        providerHandle: "test-user",
        providerType: "GITHUB",
        email: "test@example.test",
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: "sub-test",
        userID: harness.state.userId,
        orgID: null,
        teamID: null,
        customerId: "customer-test",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    },
    200,
  );
}

async function publishHost(
  websocketUrl: string,
  startedAt: string,
): Promise<void> {
  const path = hostPidMetadataPath(config.environment);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      pid: process.pid,
      hostId: HOST_ID,
      version: "1.0.0",
      websocketUrl,
      startedAt,
      processStartIdentity: null,
    }),
  );
}

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    async (
      input: RequestInfo | URL,
      init: RequestInit | undefined,
    ): Promise<Response> => {
      const url = new URL(requestUrl(input));
      if (url.pathname.endsWith("/team-release") && init?.method === "GET")
        return new Response(null, { status: 404 });
      if (harness.state.offline) throw new TypeError("fetch failed");
      if (url.pathname === "/api/v3/user/negotiated") {
        return acceptedIdentity();
      }
      if (url.pathname === "/api/v3/hosts") {
        return jsonResponse(
          {
            hosts: [
              {
                hostId: HOST_ID,
                owner: harness.state.released
                  ? { kind: "user", id: harness.state.userId }
                  : { kind: "team", id: TEAM_ID, name: "Acme" },
                kind: "personal",
                ...(harness.state.rowGeneration === null
                  ? {}
                  : { sharingGeneration: harness.state.rowGeneration }),
              },
            ],
          },
          200,
        );
      }
      if (url.pathname === `/api/v3/hosts/${HOST_ID}/team-release`) {
        if (harness.state.otherClaimTakesIt) {
          harness.state.released = true;
          harness.state.rowGeneration = 2;
          harness.state.computerServesClaimant = true;
          await publishHost(REPLACEMENT_URL, "2026-12-03T00:00:01.000Z");
          return new Response(null, { status: 404 });
        }
        if (harness.state.releaseStatus !== 204)
          return new Response(null, { status: harness.state.releaseStatus });
        harness.state.released = true;
        const savedPass = harness.state.releaseSavedPass;
        if (savedPass !== null)
          await saveHostPass(savedPass.userId, HOST_ID, savedPass.token);
        await publishHost(REPLACEMENT_URL, "2026-12-03T00:00:01.000Z");
        harness.state.lifecycleEvents.push("release-succeeded");
        if (harness.state.mode === "not-confirmed") {
          vi.useFakeTimers({
            toFake: [
              "setTimeout",
              "clearTimeout",
              "setInterval",
              "clearInterval",
              "Date",
            ],
          });
        }
        return new Response(null, { status: 204 });
      }
      if (url.pathname === `/api/v3/hosts/${HOST_ID}/session-grant`) {
        harness.state.sessionGrantRequests += 1;
        if (harness.state.rejectedPredatingPass)
          harness.state.sessionGrantRequestsAfterRefusal += 1;
        if (harness.state.rejectedPredatingPass && !harness.state.released)
          harness.state.sessionGrantRequestsAfterRefusalBeforeRelease += 1;
        return jsonResponse(
          {
            session_grant: harness.state.claimTenureSequence
              ? harness.state.released
                ? RETURNED_PERSONAL_PASS
                : CURRENT_TEAM_PASS
              : NEW_PASS,
            session_grant_expires_in: 3_600,
          },
          200,
        );
      }
      return jsonResponse({ url: url.toString() }, 404);
    },
  );
}

function commandContext(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: config.environment,
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

async function tokenTable(): Promise<HostTokenTable> {
  return await createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 10,
  }).load();
}

async function saveHostPass(
  userId: string,
  hostId: string,
  token: string,
): Promise<void> {
  await createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 10,
  }).update((latest) => {
    const forUser = new Map(
      latest.get(hostTokenSessionKey(userId, userId)) ?? [],
    );
    forUser.set(hostId, { token, expiresAtMs: Date.now() + 3_600_000 });
    return new Map(latest).set(hostTokenSessionKey(userId, userId), forUser);
  });
}

const SIBLING_SIGN_IN = "sibling-sign-in";

/** The passes another sign-in of the same person saved while the team owned the computer. */
async function saveSiblingSignInPasses(): Promise<void> {
  const sibling = hostTokenSessionKey(harness.state.userId, SIBLING_SIGN_IN);
  const expiresAtMs = Date.now() + 3_600_000;
  await createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 10,
  }).update((latest) =>
    new Map(latest).set(
      sibling,
      new Map([
        [HOST_ID, { token: OLD_PASS, expiresAtMs }],
        [OTHER_HOST_ID, { token: OTHER_PASS, expiresAtMs }],
      ]),
    ),
  );
}

async function siblingSignInPasses(): Promise<
  ReadonlyMap<string, { readonly token: string }> | undefined
> {
  return (await tokenTable()).get(
    hostTokenSessionKey(harness.state.userId, SIBLING_SIGN_IN),
  );
}

async function waitForSocket(
  index: number,
): Promise<InstanceType<typeof harness.ScriptSocket>> {
  await vi.waitFor(
    () => expect(harness.sockets.length).toBeGreaterThan(index),
    WAIT,
  );
  const socket = harness.sockets[index];
  if (socket === undefined) throw new Error("host socket was not created");
  return socket;
}

// Taken before any case fakes the clock.
const realSetTimeout = globalThis.setTimeout;

/**
 * Runs the fake clock `stepMs` at a time until `work` ends. One jump would miss
 * a wait it starts only after a file read that is still running at the jump.
 */
async function untilSettled<T>(work: Promise<T>, stepMs: number): Promise<T> {
  const progress = { settled: false };
  const settled = work.finally(() => {
    progress.settled = true;
  });
  while (!progress.settled) {
    await vi.advanceTimersByTimeAsync(stepMs);
    await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
  }
  return settled;
}

beforeEach(async () => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  const person = nextCasePerson();
  harness.sockets.splice(0);
  harness.localSockets.clear();
  harness.state.mode = "confirmed";
  harness.state.released = false;
  harness.state.offline = false;
  harness.state.holdSignInAck = false;
  harness.state.signIn = unsignedHostPass({ familyId: person.userId });
  harness.state.userId = person.userId;
  harness.state.sharingGeneration = 1;
  harness.state.releaseSavedPass = null;
  harness.state.opened.length = 0;
  harness.state.openedFrames.length = 0;
  harness.state.requestedMethods.length = 0;
  harness.state.rejectedPredatingPass = false;
  harness.state.rejectOldPassBeforeRelease = false;
  harness.state.sessionGrantRequests = 0;
  harness.state.sessionGrantRequestsAfterRefusal = 0;
  harness.state.sessionGrantRequestsAfterRefusalBeforeRelease = 0;
  harness.state.claimTenureSequence = false;
  harness.state.requireTeamPassForClaimRpc = false;
  harness.state.releaseStatus = 204;
  harness.state.rowGeneration = null;
  harness.state.computerServesClaimant = false;
  harness.state.otherClaimTakesIt = false;
  harness.state.refuseOutgoingWake = false;
  harness.state.requestedTokens.length = 0;
  harness.state.lifecycleEvents.length = 0;
  harness.state.onPrompt = null;
  await seedStoredSignIn(harness.state.signIn, person.userId);
  // The reserve writer shares the pass file's lock. Finish it on real time
  // before the fake confirmation clock can exhaust the final discard's budget.
  await completeCredentialsReserve(cliCredentialsPath(config.environment));
  const secondComputerTokens = new Map([
    [HOST_ID, { token: OLD_PASS, expiresAtMs: Date.now() + 3_600_000 }],
    [OTHER_HOST_ID, { token: OTHER_PASS, expiresAtMs: Date.now() + 3_600_000 }],
  ]);
  await createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 10,
  }).update(
    (latest) =>
      new Map([
        ...latest,
        [
          hostTokenSessionKey(person.userId, person.userId),
          secondComputerTokens,
        ],
      ]),
  );
  await publishHost(HOST_URL, "2026-12-03T00:00:00.000Z");
  // The claimed computer's own enrollment record. Without it the dev slot's
  // unstamped pid record leaves the placement unread and a save is refused
  // before the running host is asked.
  const enrollmentPath = hostEnrollmentRecordPath(config.environment);
  await mkdir(dirname(enrollmentPath), { recursive: true });
  await writeFile(enrollmentPath, JSON.stringify({ hostId: HOST_ID }), "utf8");
  installFetch();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(hostEnrollmentRecordPath(config.environment), { force: true });
  await removeStoredSignIn();
  if (originalStdinIsTTY === undefined)
    Reflect.deleteProperty(process.stdin, "isTTY");
  else Object.defineProperty(process.stdin, "isTTY", originalStdinIsTTY);
});

describe("buildHostClaimCommand saved host pass", () => {
  async function prepareRepeatedClaim(): Promise<void> {
    harness.state.rejectOldPassBeforeRelease = true;
    harness.state.requireTeamPassForClaimRpc = true;
    harness.state.claimTenureSequence = true;
    harness.state.sharingGeneration = 2;
    await saveHostPass(harness.state.userId, HOST_ID, OLD_PERSONAL_PASS);
  }

  it("continues the ownership-confirmed claim after the door refuses its stale Personal pass", async () => {
    await prepareRepeatedClaim();

    const result = await buildHostClaimCommand({ yes: true })(commandContext());

    expect(harness.state.opened.map(({ token }) => token)).toContain(
      OLD_PERSONAL_PASS,
    );
    expect(harness.state.rejectedPredatingPass).toBe(true);
    expect(harness.state.requestedMethods).toContain("environment.host.read");
    expect(harness.state.requestedMethods).toContain(
      "environment.previewLocalFacts",
    );
    expect(harness.state.sessionGrantRequestsAfterRefusalBeforeRelease).toBe(1);
    const preReleaseRpcTokens = harness.state.requestedTokens
      .filter(
        ({ method }) =>
          method === "environment.host.read" ||
          method === "environment.previewLocalFacts",
      )
      .map(({ token }) => token);
    expect(preReleaseRpcTokens.length).toBe(2);
    expect(
      preReleaseRpcTokens.every((token) => token === CURRENT_TEAM_PASS),
    ).toBe(true);
    expect(
      (await tokenTable())
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.get(HOST_ID),
    ).toMatchObject({ token: RETURNED_PERSONAL_PASS });
    const ownerProbes = harness.state.openedFrames.filter(
      ({ token }) => token === NO_HOST_TOKEN_PROBE,
    );
    const outgoingWake = ownerProbes.filter(
      ({ kind, websocketUrl }) => kind === "unary" && websocketUrl === HOST_URL,
    );
    const replacementProbe = ownerProbes.filter(
      ({ kind, websocketUrl }) =>
        kind === "stream" && websocketUrl === REPLACEMENT_STREAM_URL,
    );
    expect(ownerProbes).toHaveLength(2);
    expect(outgoingWake).toHaveLength(1);
    const wakeSocket = harness.sockets.find(
      (socket) =>
        socket.kind === "unary" &&
        socket.websocketUrl === HOST_URL &&
        socket.openToken === NO_HOST_TOKEN_PROBE,
    );
    if (wakeSocket === undefined)
      throw new Error("claim wake was not captured");
    expect(harness.localSockets.has(wakeSocket)).toBe(true);
    expect(replacementProbe).toHaveLength(1);
    expect(outgoingWake[0]).toMatchObject({
      kind: "unary",
      websocketUrl: HOST_URL,
      released: true,
      frame: {
        kind: "open",
        token: "no-host-only-token",
        manifest: {},
        clientIdentity: CLI_CLIENT_IDENTITY,
      },
    });
    const outgoingFrame = outgoingWake[0];
    const replacementFrame = replacementProbe[0];
    if (outgoingFrame === undefined || replacementFrame === undefined)
      throw new Error("claim wake or replacement probe was not captured");
    const outgoingIndex = harness.state.openedFrames.indexOf(outgoingFrame);
    const replacementIndex =
      harness.state.openedFrames.indexOf(replacementFrame);
    expect(outgoingIndex).toBeGreaterThan(0);
    expect(replacementIndex).toBeGreaterThan(outgoingIndex);
    expect(outgoingWake[0]?.released).toBe(true);
    expect(result).toMatchObject({
      human: "This computer is yours.",
      data: { claimed: true, credentialProvision: { kind: "active" } },
    });
  });

  it.each([
    {
      start: "a repeated claim",
      arrange: () => {
        harness.state.released = true;
        harness.state.rowGeneration = 2;
        harness.state.computerServesClaimant = true;
      },
      team: null,
      passFate: "drops",
      siblingKeepsPass: false,
    },
    {
      start: "a release answered 404 after this person's other claim took it",
      arrange: () => {
        harness.state.otherClaimTakesIt = true;
      },
      team: "Acme",
      passFate: "drops",
      siblingKeepsPass: false,
    },
    {
      start: "a repeated claim whose row names no generation",
      arrange: () => {
        harness.state.released = true;
        harness.state.computerServesClaimant = true;
      },
      team: null,
      passFate: "keeps",
      siblingKeepsPass: true,
    },
  ])(
    "$passFate the team pass another sign-in saved for this computer when $start finds it already the claimant's and no confirmation starts",
    async ({ arrange, team, siblingKeepsPass }) => {
      arrange();
      await saveSiblingSignInPasses();

      await expect(
        buildHostClaimCommand({ yes: true })(commandContext()),
      ).resolves.toEqual({
        data: {
          claimed: true,
          hostId: HOST_ID,
          team,
          credentialProvision: null,
        },
        human: "This computer is already yours.",
        exitCode: 0,
      });

      expect(
        harness.state.opened.filter(({ kind }) => kind === "stream"),
      ).toEqual([]);
      const sibling = await siblingSignInPasses();
      expect(sibling?.has(HOST_ID)).toBe(siblingKeepsPass);
      expect(sibling?.get(OTHER_HOST_ID)).toMatchObject({ token: OTHER_PASS });
    },
  );

  it("does not wake the outgoing host when release fails", async () => {
    harness.state.releaseStatus = 503;

    await expect(
      buildHostClaimCommand({ yes: true })(commandContext()),
    ).rejects.toMatchObject({
      message: "Could not claim this computer. Try again.",
    });

    expect(harness.state.released).toBe(false);
    expect(
      harness.state.openedFrames.filter(
        ({ token }) => token === NO_HOST_TOKEN_PROBE,
      ),
    ).toHaveLength(0);
    expect(harness.state.lifecycleEvents).not.toContain("release-succeeded");
  });

  it("continues replacement confirmation when the outgoing host refuses the best-effort wake", async () => {
    await prepareRepeatedClaim();
    harness.state.refuseOutgoingWake = true;

    const result = await buildHostClaimCommand({ yes: true })(commandContext());

    expect(result).toMatchObject({
      human: "This computer is yours.",
      data: { claimed: true, credentialProvision: { kind: "active" } },
    });
    expect(harness.state.lifecycleEvents).toContain("outgoing-wake-refused");
    expect(
      harness.state.lifecycleEvents.indexOf("outgoing-wake-refused"),
    ).toBeLessThan(
      harness.state.lifecycleEvents.indexOf("replacement-confirmation"),
    );
  });

  it("wakes the validated pre-release URL when the same host restarts during confirmation", async () => {
    await prepareRepeatedClaim();
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    });
    harness.state.onPrompt = async () =>
      publishHost(PROMPT_RESTART_URL, "2026-12-03T00:00:02.000Z");

    const result = await buildHostClaimCommand({ yes: false })(
      commandContext(),
    );

    expect(result).toMatchObject({
      human: "This computer is yours.",
      data: { claimed: true, credentialProvision: { kind: "active" } },
    });
    const outgoingWakes = harness.state.openedFrames.filter(
      ({ kind, token }) => kind === "unary" && token === NO_HOST_TOKEN_PROBE,
    );
    expect(outgoingWakes).toHaveLength(1);
    expect(outgoingWakes[0]).toMatchObject({
      websocketUrl: PROMPT_RESTART_URL,
      released: true,
    });
    expect(harness.state.openedFrames).toContainEqual(
      expect.objectContaining({
        kind: "stream",
        token: NO_HOST_TOKEN_PROBE,
        websocketUrl: REPLACEMENT_STREAM_URL,
      }),
    );
  });

  it("replaces the claimed computer's pass and uses it when authn is unreachable", async () => {
    const ctx = commandContext();
    const claiming = buildHostClaimCommand({ yes: true })(ctx);
    const hostRead = await waitForSocket(0);
    expect(
      await hostRead.waitForFrame((frame) => frame.kind === "open"),
    ).toMatchObject({
      token: OLD_PASS,
    });
    await hostRead.waitForFrame((frame) => frame.kind === "request");
    const preview = await waitForSocket(1);
    await preview.waitForFrame((frame) => frame.kind === "request");

    const outgoingWake = await waitForSocket(2);
    await outgoingWake.waitForFrame((frame) => frame.kind === "open");
    const replacementProbe = await waitForSocket(3);
    await replacementProbe.waitForFrame((frame) => frame.kind === "open");
    const invited = await waitForSocket(4);
    await invited.waitForFrame((frame) => frame.kind === "open");
    await expect(claiming).resolves.toMatchObject({
      human: "This computer is yours.",
      data: { claimed: true, credentialProvision: { kind: "active" } },
    });

    const currentTokens = await tokenTable();
    expect(
      currentTokens
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.get(HOST_ID),
    ).toMatchObject({
      token: NEW_PASS,
    });
    expect(
      harness.state.opened.filter(({ kind }) => kind === "stream")[0]?.token,
    ).toBe(NO_HOST_TOKEN_PROBE);

    harness.state.offline = true;
    const savedTokenCall = buildConfigEnvSetCommand({
      key: "CLAIM_REGRESSION",
      value: "works",
    })(commandContext());
    const secondCommandSocket = await waitForSocket(harness.sockets.length);
    await secondCommandSocket.waitForFrame((frame) => frame.kind === "request");
    await expect(savedTokenCall).resolves.toMatchObject({
      human: "CLAIM_REGRESSION=works",
    });
    expect(
      harness.state.opened.findLast(({ kind }) => kind === "unary")?.token,
    ).toBe(NEW_PASS);
    expect(harness.state.requestedMethods).toContain("config.env.set");
  });

  it("forgets only the claimed computer's pass when confirmation times out", async () => {
    harness.state.mode = "not-confirmed";
    const ctx = commandContext();
    const claiming = buildHostClaimCommand({ yes: true })(ctx);
    const hostRead = await waitForSocket(0);
    await hostRead.waitForFrame((frame) => frame.kind === "request");
    const preview = await waitForSocket(1);
    await preview.waitForFrame((frame) => frame.kind === "request");
    await waitForSocket(2);
    await waitForSocket(3);
    await waitForSocket(4);
    await expect(untilSettled(claiming, 500)).resolves.toMatchObject({
      human:
        "This computer is yours.\nhost authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it",
    });

    const currentTokens = await tokenTable();
    expect(
      currentTokens
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.has(HOST_ID),
    ).toBe(false);
    expect(
      currentTokens
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.get(OTHER_HOST_ID),
    ).toMatchObject({
      token: OTHER_PASS,
    });

    harness.state.offline = true;
    const secondCall = buildConfigEnvSetCommand({
      key: "CLAIM_REGRESSION",
      value: "works",
    })(commandContext());
    const secondResult = secondCall.then(
      (result) => ({ kind: "resolved" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    const noTokenSocket = await waitForSocket(harness.sockets.length);
    await noTokenSocket.waitForFrame((frame) => frame.kind === "open");
    expect(await secondResult).toMatchObject({
      kind: "rejected",
      error: {
        message:
          "Host is not provisioned - run `traycer login` on the host machine to authorize it",
      },
    });
    expect(
      harness.state.opened.findLast(({ kind }) => kind === "unary")?.token,
    ).toBe(NO_HOST_TOKEN_PROBE);
    expect(harness.state.rejectedPredatingPass).toBe(false);
  });

  it("keeps a sibling claim deletion out of a running source's next saved write", async () => {
    let mintCalls = 0;
    const source = createHostTokenSource({
      persistence: createHostTokenFilePersistence({
        environment: config.environment,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 10,
      }),
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({
          kind: "unavailable",
          detail: "authn offline",
        });
      },
      signIn: (userId) =>
        userId === harness.state.userId ? harness.state.signIn : null,
      now: () => Date.now(),
    });
    await source.whenLoaded();
    expect(source.current(harness.state.userId, HOST_ID)).toMatchObject({
      token: OLD_PASS,
    });

    await forgetCliTeamHostToken(harness.state.userId, HOST_ID, 1, 1_000);
    expect(source.current(harness.state.userId, HOST_ID)).toMatchObject({
      token: OLD_PASS,
    });

    await expect(
      source.adopt(
        harness.state.userId,
        SAVED_WRITE_HOST_ID,
        { token: "saved-write-pass", expiresAtMs: Date.now() + 60_000 },
        source.era(harness.state.userId),
        () => true,
      ),
    ).resolves.toBe(true);

    await expect(
      source.obtain(harness.state.userId, HOST_ID, false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "unavailable", detail: "authn offline" });
    expect(mintCalls).toBe(1);

    const currentTokens = await tokenTable();
    const current = currentTokens.get(
      hostTokenSessionKey(harness.state.userId, harness.state.userId),
    );
    expect(current?.has(HOST_ID)).toBe(false);
    expect(current?.get(OTHER_HOST_ID)).toMatchObject({ token: OTHER_PASS });
    expect(current?.get(SAVED_WRITE_HOST_ID)).toMatchObject({
      token: "saved-write-pass",
    });
  });

  it("keeps a newer personal pass saved by another process during release", async () => {
    harness.state.mode = "not-confirmed";
    const newerPass = unsignedHostPass({
      hostId: HOST_ID,
      sharingGeneration: 2,
      iat: 1_700_000_002,
    });
    harness.state.releaseSavedPass = {
      userId: harness.state.userId,
      token: newerPass,
    };
    const claiming = buildHostClaimCommand({ yes: true })(commandContext());
    await waitForSocket(4);
    await expect(untilSettled(claiming, 500)).resolves.toMatchObject({
      human:
        "This computer is yours.\nhost authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it",
    });

    expect(
      (await tokenTable())
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.get(HOST_ID),
    ).toMatchObject({ token: newerPass });
  });

  it.each([
    {
      description: "discards a pass for the ownership the claim ended",
      sharingGeneration: 1,
      savedPass: OLD_PASS,
      retained: false,
    },
    {
      description: "discards team passes when the host reports no generation",
      sharingGeneration: null,
      savedPass: OLD_PASS,
      retained: false,
    },
    {
      description: "keeps a team pass for a later ownership of the computer",
      sharingGeneration: 1,
      savedPass: LATER_TEAM_PASS,
      retained: true,
    },
  ])("$description", async ({ sharingGeneration, savedPass, retained }) => {
    harness.state.mode = "not-confirmed";
    harness.state.holdSignInAck = true;
    harness.state.sharingGeneration = sharingGeneration;
    const claiming = buildHostClaimCommand({ yes: true })(commandContext());
    const invited = await waitForSocket(4);
    const open = await invited.waitForFrame((frame) => frame.kind === "open");

    await vi.waitFor(async () => {
      expect(
        (await tokenTable())
          .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
          ?.has(HOST_ID),
      ).toBe(false);
    }, WAIT);
    // Small steps: the claim's own waits must not run out while this saves.
    await untilSettled(
      saveHostPass(harness.state.userId, HOST_ID, savedPass),
      2,
    );
    invited.fireFrame({
      kind: "openAck",
      manifest: open.manifest,
      capabilities: [],
      hostCredentialState: "missing",
    });
    await expect(untilSettled(claiming, 500)).resolves.toMatchObject({
      human:
        "This computer is yours.\nhost authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it",
    });

    const currentTokens = await tokenTable();
    const claimedComputerPass = currentTokens
      .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
      ?.get(HOST_ID);
    if (retained) {
      expect(claimedComputerPass).toMatchObject({ token: savedPass });
    } else {
      expect(claimedComputerPass).toBeUndefined();
    }
    expect(
      currentTokens
        .get(hostTokenSessionKey(harness.state.userId, harness.state.userId))
        ?.get(OTHER_HOST_ID),
    ).toMatchObject({ token: OTHER_PASS });
  });
});
