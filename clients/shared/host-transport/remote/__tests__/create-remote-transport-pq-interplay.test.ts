import type { RemoteRegistration } from "../remote-registration";
import {
  DirectoryIssue,
  type DirectoryRead,
} from "../../../host-client/ordered-directory";
import {
  NO_TRANSPORT_EVIDENCE,
  type TransportEvidenceReporter,
} from "@traycer-clients/shared/host-selection/transport-evidence";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  defineVersionedRpcRegistry,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/index";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { MuxFrameType, QosClass } from "@traycer/protocol/host-transport/mux";
import {
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  NOISE_V1_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE0_BYTES,
} from "@traycer/protocol/crypto/noise";
import {
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RECONNECT_INITIAL_BACKOFF_MS,
  RELAY_DIAL_TIMEOUT_MS,
} from "@traycer/protocol/host-transport/remote/config";
import { NoiseChannel } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type { OpenFrameBearerSource } from "../../../auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
  type HostTokenSource,
} from "../../../auth/host-token-source";
import {
  applyHostKeyPins,
  applyHostPqKeySignal,
  clearHostKeyPinStore,
  firstHostPqRead,
  installHostKeyPinStore,
  type HostKeyPinStore,
} from "../../../host-client/host-key-pin";
import { memoryRegistrations } from "../../../host-client/host-registration";
import { HostBindingAuthorityRegistry } from "../../../host-client/host-binding-authority-registry";
import { HostRequestCoordinator } from "../../../host-client/host-request-coordinator";
import {
  hostListItemToDirectoryEntry,
  hostRegistryUrl,
} from "../../../host-client/remote-fetcher";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
  tryAcquireReadyRemoteSession,
  retireAllRemoteSessions,
  retireRemoteSessionsExcept,
  wakeHeldRemoteSessions,
} from "../active-remote-sessions";
import type { StreamAuthRevalidator } from "../../../auth/bearer-revalidator";
import type { IStreamWebSocketFactory } from "../../ws-stream-factory";
import { cursorStreamRegistry } from "./cursor-stream-registry";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { createWhatwgStreamWebSocketFactoryWith } from "../../whatwg-stream-ws-factory";
import { hostDialGate } from "../../ws-dial-gate";
import {
  FakeNativeWebSocket,
  holdEveryGateSlot,
} from "../../../test-fixtures/dial-gate-harness";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "../create-remote-transport";
import { RemoteSession } from "../remote-session";
import * as tokenLease from "../../../auth/host-token-lease";
import * as hostKeyPins from "../../../host-client/host-key-pin";
import { advanceFeedingHost } from "./reauth-test-support";
import { SESSION_CAPABILITY_CREDENTIAL_UPDATE } from "@traycer/protocol/host-transport/mux";
import { FakeRelayHost } from "./fake-relay-host";
import { unsignedJwt } from "../../../test-fixtures/unsigned-jwt";

/**
 * What the opener dials, by what the directory entry gives it and what build
 * answers: hybrid exactly when it holds K, NK otherwise.
 */

const rpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const streamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

const RELEASED_REFUSAL: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "released-host-token-refusal",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

/** One object for every transport, so two of one route share a cache entry. */
const BEARER_SOURCE: OpenFrameBearerSource = {
  getBearerToken: () => "bearer-token",
  identity: { userId: "user-pq-interplay" },
};

/** A second relay route of the same host, which supersedes the first. */
const SECOND_ROUTE = "wss://other-relay.invalid/attach";

const WAIT = { timeout: 10_000, interval: 20 } as const;
const TEST_BUDGET_MS = 15_000;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function observeDirectory(
  registry: string,
  rows: readonly HostListItem[],
  read: DirectoryRead,
) {
  const issue = new DirectoryIssue(registry, read, false);
  try {
    const result = await issue.accept(rows);
    if (result.kind === "failed" || result.kind === "discarded")
      throw new Error("directory did not answer");
    const admitted = new Map<string, RemoteRegistration>();
    for (const { hostId } of rows) {
      const admission = result.lookup(hostId);
      if (admission.kind === "present")
        admitted.set(hostId, {
          registry,
          authority: read.authority,
          admission,
        });
    }
    return {
      hosts: [...admitted.keys()],
      take(hostId: string) {
        const entry = admitted.get(hostId);
        if (!entry) throw new Error("expected an admitted registration");
        return entry;
      },
    };
  } finally {
    issue.finish();
  }
}

interface TransportInput {
  readonly rpcRegistry: VersionedRpcRegistry | undefined;
  readonly registration: RemoteRegistration | undefined;
  readonly relay: FakeRelayHost;
  readonly hostId: string;
  readonly hostPqPublicKey: string | null;
  readonly evidence: TransportEvidenceReporter;
  readonly mintSignal: AbortSignal;
  readonly relayAttachUrl: string;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly streamRegistry: VersionedStreamRpcRegistry;
  readonly opensReleasedWay: () => boolean;
  readonly confirmRow: (() => Promise<void>) | null;
  readonly bearerSource: OpenFrameBearerSource;
  readonly auth: StreamAuthRevalidator | null;
  readonly hostTokens: HostTokenSource;
  readonly beforeGrant:
    | ((stillAsked: () => boolean) => Promise<boolean>)
    | undefined;
}

function transportInput(
  relay: FakeRelayHost,
  hostId: string,
  hostPqPublicKey: string | null,
): TransportInput {
  return {
    rpcRegistry: undefined,
    registration: undefined,
    beforeGrant: undefined,
    relay,
    hostId,
    hostPqPublicKey,
    evidence: NO_TRANSPORT_EVIDENCE,
    mintSignal: new AbortController().signal,
    relayAttachUrl: "wss://relay.invalid/attach",
    webSocketFactory: relay.factory,
    streamRegistry,
    opensReleasedWay: () => false,
    confirmRow: null,
    bearerSource: BEARER_SOURCE,
    auth: null,
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (): Promise<HostTokenMintOutcome> =>
        Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
  };
}

function buildTransport(input: TransportInput) {
  const { relay, hostId, hostPqPublicKey, evidence, mintSignal } = input;
  return createRemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >({
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: input.opensReleasedWay,
    confirmRowBeforeSignIn: input.confirmRow,
    hostId,
    userId: input.bearerSource.identity.userId,
    relayAttachUrl: input.relayAttachUrl,
    authnBaseUrl: "https://authn.invalid",
    registration: input.registration,
    beforeGrant: input.beforeGrant,
    hostPublicKey: toHex(relay.hostStaticPublicKey),
    hostPqPublicKey,
    bearer: () => input.bearerSource,
    hostTokens: input.hostTokens,
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
    cloudAuthorized: () => true,
    auth: input.auth,
    clock: null,
    rpcRegistry: input.rpcRegistry ?? rpcRegistry,
    streamRegistry: input.streamRegistry,
    webSocketFactory: input.webSocketFactory,
    requestId: () => "req-pq-interplay",
    proactiveWakeEligible: true,
    evidence,
    mintSignal,
  });
}

/** Every opened view: a displaced one is no longer the cache's to close. */
const opened: Array<{ readonly close: () => void }> = [];

function openTransport(input: TransportInput) {
  const built = buildTransport(input);
  if (built === null) throw new Error("expected a built transport");
  opened.push(built.session);
  return built;
}

function grantResponse(
  sessionGrant: string,
  sessionGrantExpiresIn: number,
): Response {
  return new Response(
    JSON.stringify({
      grant: "jws-pq-interplay",
      role: "client",
      expires_in: 120,
      session_grant: sessionGrant,
      session_grant_expires_in: sessionGrantExpiresIn,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function stubGrantMint(answer: () => Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(answer);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function resetSharedState(): void {
  for (const session of opened.splice(0)) session.close();
  retireAllRemoteSessions();
  clearHostKeyPinStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

describe("createRemoteHostTransport old and new handshakes", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
  });

  afterEach(() => {
    resetSharedState();
    for (const native of FakeNativeWebSocket.instances.splice(0))
      native.fireClose(1006, "test-cleanup");
  });

  function registrationFixture() {
    const relay = new FakeRelayHost();
    const hostId = "host-registration";
    const registry = hostRegistryUrl("https://authn.invalid");
    const owner = {
      kind: "user",
      id: BEARER_SOURCE.identity.userId,
    } as const;
    const control = new AbortController();
    const authority = {
      userId: owner.id,
      signal: control.signal,
      canAccess: () => true,
    };
    const info = vi.fn();
    const observe = (registrationRevision: string) =>
      observeDirectory(
        registry,
        [{ ...keyedRow(relay, hostId), owner, registrationRevision }],
        { authority, current: () => true, info },
      );
    const input = transportInput(relay, hostId, relay.hostPqPublicKeyWire);
    return {
      relay,
      hostId,
      registry,
      owner,
      control,
      authority,
      observe,
      info,
      input,
    };
  }
  async function ready(input: TransportInput) {
    const held = openTransport(input);
    const attached = Promise.withResolvers<void>();
    const stop = held.session.subscribeHostAttached(attached.resolve);
    held.session.start();
    await attached.promise;
    stop();
    return held;
  }

  describe("registration at the point of use", () => {
    const statusContract = defineRpcContract({
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({}),
      responseSchema: z.object({ ready: z.boolean() }),
    });
    const statusRegistry: VersionedRpcRegistry =
      defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
        "host.status": {
          1: {
            latestMinor: 0,
            versions: {
              0: {
                contract: statusContract,
                upgradeFromPreviousVersion: null,
              },
            },
            downgradePathsFromLatest: {},
          },
        },
      });
    it("a different registry's baseline cannot close this legacy host", async () => {
      const { hostId, relay, authority, owner } = registrationFixture();
      const legacy = await ready(
        transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      );
      await observeDirectory(
        hostRegistryUrl("https://elsewhere.invalid"),
        [{ ...keyedRow(relay, hostId), owner, registrationRevision: "12" }],
        { authority, current: () => true, info: vi.fn() },
      );
      expect(legacy.session.isReady()).toBe(true);
    });
    it.each(["before notice", "during close"] as const)(
      "refuses a queued dial when a slot opens %s",
      async (timing) => {
        vi.useFakeTimers();
        vi.stubGlobal("WebSocket", FakeNativeWebSocket);
        const holders = await holdEveryGateSlot();
        const { input, registry, authority, owner, relay, hostId } =
          registrationFixture();
        const bRelay = new FakeRelayHost();
        const observeBoth = (registrationRevision: string) =>
          observeDirectory(
            registry,
            [
              { ...keyedRow(relay, hostId), owner, registrationRevision },
              { ...keyedRow(bRelay, "host-b"), owner, registrationRevision },
            ],
            { authority, current: () => true, info: vi.fn() },
          );
        const initial = await observeBoth("7");
        const started: string[] = [];
        async function queue(base: TransportInput) {
          const queued = Promise.withResolvers<void>();
          const gated = createWhatwgStreamWebSocketFactoryWith((url) => {
            started.push(base.hostId);
            return new WebSocket(url);
          });
          const view = openTransport({
            ...base,
            webSocketFactory: {
              create: (url, priority) => {
                const wire = gated.create(url, priority);
                queued.resolve();
                return wire;
              },
            },
          });
          view.session.start();
          await queued.promise;
          return view;
        }
        const a = await queue({ ...input, registration: initial.take(hostId) });
        const b = await queue({
          ...transportInput(bRelay, "host-b", bRelay.hostPqPublicKeyWire),
          registration: initial.take("host-b"),
        });
        expect(hostDialGate.stats().queued).toBe(2);
        if (timing === "during close") holders[0]?.fireOpen();
        const expected = timing === "during close" ? [hostId] : [];
        expect(started).toEqual(expected);
        const retiring = observeBoth("12");
        expect(
          memoryRegistrations.get(registry, hostId)?.accepted
            .registrationRevision,
        ).toBe("12");
        if (timing === "before notice") holders[0]?.fireOpen();
        await retiring;
        expect(a.session.isClosed()).toBe(true);
        expect(b.session.isClosed()).toBe(true);
        expect(started).toEqual(expected);
      },
    );
    it.each([
      "abort-first",
      "replace-first",
      "replace-only",
      "caller-cancel",
      "refused-then-back",
      "stale-refused-then-back",
    ] as const)(
      "borrower checks withdrawal independently of replacement %s",
      async (order) => {
        const {
          input,
          hostId,
          relay,
          observe,
          control,
          owner,
          registry,
          authority,
        } = registrationFixture();
        const registration = (await observe("7")).take(hostId);
        relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
        const held = await ready({
          ...input,
          registration,
          rpcRegistry: statusRegistry,
          auth: { revalidateForReconnect: async () => "rejected" },
        });
        const borrow = tryAcquireReadyRemoteSession<HostRpcRegistry>(hostId);
        if (!borrow) throw new Error("borrow unavailable");
        const caller = new AbortController();
        const bindings = new HostBindingAuthorityRegistry();
        const row = keyedRow(relay, hostId);
        const host = hostListItemToDirectoryEntry(row, input.relayAttachUrl);
        const binding = bindings.capture(host, host);
        const refused =
          order === "refused-then-back" || order === "stale-refused-then-back";
        const send = RemoteSession.prototype.sendUnary;
        vi.spyOn(RemoteSession.prototype, "sendUnary").mockImplementation(
          async function (
            this: RemoteSession<
              VersionedRpcRegistry,
              VersionedStreamRpcRegistry
            >,
            ...args
          ) {
            const result = await send.apply(this, args);
            if (order === "abort-first") control.abort();
            const changed = await observeDirectory(
              registry,
              [
                {
                  ...keyedRow(relay, hostId),
                  owner,
                  registrationRevision: "12",
                },
              ],
              {
                authority: {
                  ...authority,
                  signal: new AbortController().signal,
                },
                current: () => true,
                info: vi.fn(),
              },
            );
            if (changed.hosts.length !== 1) throw new Error("no successor");
            if (order === "replace-first") control.abort();
            if (order === "caller-cancel") caller.abort();
            if (refused) {
              const next = { ...host, websocketUrl: SECOND_ROUTE };
              bindings.capture(next, next);
              const offline = hostListItemToDirectoryEntry(
                { ...row, status: { ...row.status, connectivity: "offline" } },
                input.relayAttachUrl,
              );
              if (order === "stale-refused-then-back")
                expect(() => bindings.capture(next, offline)).toThrow();
              else bindings.capture(offline, offline);
              bindings.capture(host, host);
            }
            return result;
          },
        );
        try {
          const reply = borrow.sendUnary(
            "host.status",
            {},
            refused ? binding.abortSignal : caller.signal,
            undefined,
          );
          if (order === "replace-only")
            await expect(reply).resolves.toEqual({ ready: true });
          else
            await expect(reply).rejects.toThrow(
              "borrowed remote session identity was superseded",
            );
          expect(relay.unaryResponses.length).toBe(1);
          expect(held.session.isClosed()).toBe(true);
        } finally {
          bindings.dispose();
          borrow.release();
        }
      },
    );
    it.each(["captured", "legacy"] as const)(
      "no frame written after the replacement has committed (%s view)",
      async (kind) => {
        const { input, relay, observe, registry, hostId } =
          registrationFixture();
        // A legacy view has no capture: its first numbered baseline is the change.
        const registration =
          kind === "captured" ? (await observe("7")).take(hostId) : undefined;
        relay.streamManifest = buildStreamManifest(
          cursorStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        const writes: string[] = [];
        const held = await ready({
          ...input,
          registration,
          streamRegistry: cursorStreamRegistry,
          webSocketFactory: {
            create: (url, priority) => {
              const ws = relay.factory.create(url, priority);
              const send = ws.send.bind(ws);
              ws.send = (data) => {
                if (typeof data !== "string")
                  writes.push(
                    memoryRegistrations.get(registry, hostId)?.accepted
                      .registrationRevision ?? "none",
                  );
                send(data);
              };
              return ws;
            },
          },
        });
        const replaced = Promise.withResolvers<void>();
        const encrypt = NoiseChannel.prototype.encrypt;
        vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
          async function (this: NoiseChannel, frame: Uint8Array) {
            const result = await encrypt.call(this, frame);
            // Commit in the turn between sealing and the writer resuming.
            if (frame[1] === MuxFrameType.SUBSCRIBE)
              queueMicrotask(() => {
                void observe("12").then(
                  () => replaced.resolve(),
                  replaced.reject,
                );
              });
            return result;
          },
        );
        const sub = held.session.subscribe("cursor.subscribe", {
          cursor: null,
        });
        sub.onServerFrame(() => undefined);
        await replaced.promise;
        expect(held.session.isClosed()).toBe(true);
        const before = kind === "captured" ? "7" : "none";
        expect(writes).toEqual([before, before]);
      },
    );
    it.each(["mint", "sign-in refresh", "save"] as const)(
      "ends a refused session's recovery during %s",
      async (pause) => {
        const { hostId, input, relay, observe, owner } = registrationFixture();
        const started = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        const createAuth = tokenLease.hostTokenSessionAuth;
        vi.spyOn(tokenLease, "hostTokenSessionAuth").mockImplementation(
          (...args) => {
            const { auth, door } = createAuth(...args);
            return {
              door,
              auth: {
                ...auth,
                revalidateRefused: (...params) =>
                  auth.revalidateRefused(...params).finally(finished.resolve),
              },
            };
          },
        );
        const wait = () => {
          started.resolve();
          return resume.promise;
        };
        let calls = 0;
        let signIn = "before";
        const memory = createMemoryHostTokenPersistence();
        const hostTokens = createHostTokenSource({
          persistence: {
            ...memory,
            update: async (change) => {
              const persisted = await memory.update(change);
              if (pause === "save" && calls > 0) await wait();
              return persisted;
            },
          },
          signIn: () => signIn,
          now: Date.now,
          mint: async () => {
            calls++;
            if (pause === "mint") await wait();
            if (pause === "sign-in refresh" && calls === 1)
              return { kind: "sign-in-rejected" };
            return {
              kind: "ok",
              token: {
                token: "replacement",
                expiresAtMs: Date.now() + 600_000,
              },
            };
          },
        });
        const view = await ready({
          ...input,
          hostTokens,
          registration:
            pause === "sign-in refresh"
              ? undefined
              : (await observe("7")).take(hostId),
          auth: {
            revalidateForReconnect: async () => {
              await wait();
              signIn = "after";
              return "rotated";
            },
          },
        });
        const changed = vi.fn();
        const stop = hostTokens.subscribe(changed);
        await relay.sendSessionFatal({
          ...RELEASED_REFUSAL,
          doorReason: "token_expired",
        });
        await started.promise;
        await observe("12");
        expect(view.session.isClosed()).toBe(true);
        resume.resolve();
        await finished.promise;
        stop();
        expect(calls).toBe(1);
        expect(hostTokens.current(owner.id, hostId)?.token).toBe(
          "host-token-pq-interplay",
        );
        expect(changed).not.toHaveBeenCalled();
      },
    );
    it.each([
      "version",
      "route",
      "before send",
      "cancel first",
      "cancel last",
      "sign out",
      "removed",
      "stale request",
      "removed then back",
      "dispose",
    ] as const)(
      "checks FIFO reply delivery across a binding change (%s)",
      async (change) => {
        const registry = new HostBindingAuthorityRegistry();
        const coordinator = new HostRequestCoordinator({
          registry: statusRegistry,
          schedulingPolicy: {
            modeFor: () => "fifo",
            joinResponseTimeoutMs: () => null,
          },
        });
        const { input, relay, hostId, owner } = registrationFixture();
        relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
        const view = await ready({ ...input, rpcRegistry: statusRegistry });
        const host = hostListItemToDirectoryEntry(
          keyedRow(relay, hostId),
          input.relayAttachUrl,
        );
        const binding = registry.capture(host, host);
        const context = new AbortController();
        const dispatch = new AbortController();
        const replace = () => {
          const next =
            change === "version"
              ? { ...host, version: "2.0.1" }
              : { ...host, websocketUrl: SECOND_ROUTE };
          registry.capture(next, next);
        };
        relay.unaryResponseFor = () => {
          if (change === "cancel first")
            dispatch.abort("host-binding-replaced");
          if (change === "removed")
            expect(() => registry.capture(host, null)).toThrow();
          else replace();
          if (
            change === "stale request" ||
            change === "removed then back" ||
            change === "dispose"
          ) {
            const latest = { ...host, version: "2.0.2" };
            registry.capture(latest, latest);
            if (change === "dispose") registry.dispose();
            else if (change === "removed then back") {
              expect(() => registry.capture(latest, null)).toThrow();
              registry.capture(host, host);
            } else expect(() => registry.capture(host, latest)).toThrow();
          }
          if (change === "cancel last") dispatch.abort();
          if (change === "sign out") context.abort("auth-signed-out");
          return { result: { ready: true }, error: null };
        };
        try {
          const requested = coordinator.request({
            hostId,
            userId: owner.id,
            method: "host.status",
            params: {},
            signal: undefined,
            authorityDomain: {
              bindingToken: binding.token,
              requestContext: context,
            },
            lifetimes: { context: context.signal, dispatch: dispatch.signal },
            authority: {
              endpoint: binding.endpoint,
              bearer: input.bearerSource,
              abortSignal: binding.abortSignal,
              cloudAuthorized: () => true,
            },
            execute: ({ abortSignal }) => {
              if (change === "before send") replace();
              return view.session.sendUnary(
                "host.status",
                {},
                null,
                abortSignal,
                null,
                30000,
                false,
                null,
              );
            },
          });
          if (
            change === "version" ||
            change === "route" ||
            change === "stale request"
          )
            await expect(requested).resolves.toEqual({ ready: true });
          else if (change === "before send")
            await expect(requested).rejects.toMatchObject({
              mayHaveDispatched: false,
            });
          else
            await expect(requested).rejects.toThrow("Remote session is closed");
          expect(relay.unaryResponses).toHaveLength(
            change === "before send" ? 0 : 1,
          );
        } finally {
          coordinator.dispose();
          registry.dispose();
        }
      },
    );
    it.each(["deadline", "cancel", "deadline then sign out"] as const)(
      "settles a served request after a dispatch %s",
      async (reason) => {
        const { input, relay } = registrationFixture();
        relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
        const stop = new AbortController();
        const lifetime = new AbortController();
        relay.unaryResponseFor = () => {
          if (reason === "cancel") stop.abort();
          else stop.abort(new DOMException("deadline", "TimeoutError"));
          if (reason === "deadline then sign out") lifetime.abort();
          return { result: { ready: true }, error: null };
        };
        const view = await ready({
          ...input,
          rpcRegistry: statusRegistry,
          mintSignal: lifetime.signal,
          bearerSource: {
            ...input.bearerSource,
            getBearerToken: () => {
              lifetime.signal.throwIfAborted();
              return input.bearerSource.getBearerToken();
            },
          },
        });
        const signal = AbortSignal.any([lifetime.signal, stop.signal]);
        const result = view.session.sendUnary(
          "host.status",
          {},
          null,
          signal,
          null,
          30000,
          false,
          null,
        );
        if (reason === "deadline")
          await expect(result).resolves.toEqual({ ready: true });
        else await expect(result).rejects.toThrow("Remote session is closed");
        expect(relay.unaryResponses).toHaveLength(1);
      },
    );
    it.each(["independent", "shared"] as const)(
      "keeps live readers with %s signals separate through reply and withdrawal",
      async (lifetime) => {
        const {
          input,
          observe,
          authority,
          registry,
          relay,
          hostId,
          owner,
          control,
        } = registrationFixture();
        relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
        const original = (await observe("7")).take(hostId);
        const first = await ready({
          ...input,
          registration: original,
          rpcRegistry: statusRegistry,
        });
        const secondScope =
          lifetime === "shared" ? control : new AbortController();
        const read = await observeDirectory(
          registry,
          [{ ...keyedRow(relay, hostId), owner, registrationRevision: "7" }],
          {
            authority: { ...authority, signal: secondScope.signal },
            current: () => true,
            info: vi.fn(),
          },
        );
        const other = {
          ...input,
          registration: read.take(hostId),
          rpcRegistry: statusRegistry,
        };
        const send = RemoteSession.prototype.sendUnary;
        vi.spyOn(RemoteSession.prototype, "sendUnary").mockImplementation(
          async function (
            this: RemoteSession<
              VersionedRpcRegistry,
              VersionedStreamRpcRegistry
            >,
            ...args
          ) {
            const result = await send.apply(this, args);
            openTransport(other);
            return result;
          },
        );
        await expect(
          first.session.sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            30000,
            false,
            null,
          ),
        ).resolves.toEqual({ ready: true });
        expect(first.session.isReady()).toBe(true);
        const second = openTransport(other);
        expect(second.session.isReady()).toBe(false);
        let reentered = false;
        first.session.onClosed(() => {
          if (lifetime === "independent")
            reentered = !openTransport(other).session.isClosed();
        });
        control.abort();
        expect(first.session.isClosed()).toBe(true);
        if (lifetime === "independent") {
          expect(reentered).toBe(true);
          expect(second.session.isClosed()).toBe(false);
          secondScope.abort();
        }
        expect(second.session.isClosed()).toBe(true);
      },
    );
    it.each(["captured", "legacy"] as const)(
      "does not publish a token saved across registration replacement (%s view)",
      async (kind) => {
        const { input, owner, hostId, observe } = registrationFixture();
        const registration =
          kind === "captured" ? (await observe("7")).take(hostId) : undefined;
        const saving = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        const persistence = createMemoryHostTokenPersistence();
        const hostTokens = createHostTokenSource({
          persistence: {
            load: persistence.load,
            update: async (change) => {
              const next = change(await persistence.load());
              saving.resolve();
              await release.promise;
              return next;
            },
          },
          mint: async () => ({ kind: "no-sign-in" }),
          signIn: null,
          now: () => Date.now(),
        });
        const adopt = hostTokens.adoptWithSignal?.bind(hostTokens);
        if (!adopt) throw new Error("missing adopt");
        vi.spyOn(hostTokens, "adoptWithSignal").mockImplementation((...args) =>
          adopt(...args).finally(() => finished.resolve()),
        );
        const view = openTransport({ ...input, registration, hostTokens });
        view.session.start();
        await saving.promise;
        await observe("12");
        expect(view.session.isClosed()).toBe(true);
        release.resolve();
        await finished.promise;
        expect(hostTokens.current(owner.id, hostId)).toBeNull();
      },
    );
  });

  it(
    "retires displaced and borrowed sessions even when a newer registration repeats both keys",
    async () => {
      const { hostId, relay, observe, info } = registrationFixture();
      const previous = new FakeRelayHost();
      const legacy = openTransport(
        transportInput(previous, hostId, previous.hostPqPublicKeyWire),
      );
      legacy.session.start();
      await vi.waitFor(() => expect(legacy.session.isReady()).toBe(true), WAIT);

      const input = (registration: RemoteRegistration): TransportInput => ({
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        auth: { revalidateForReconnect: () => Promise.resolve("rejected") },
      });

      const initial = await observe("7");
      expect(initial.hosts).toHaveLength(1);
      expect(legacy.session.isClosed()).toBe(true);
      const first = input(initial.take(hostId));
      const held = openTransport(first);
      held.session.start();
      await vi.waitFor(() => expect(held.session.isReady()).toBe(true), WAIT);
      const borrowed = tryAcquireReadyRemoteSession<HostRpcRegistry>(hostId);
      if (!borrowed) throw new Error("expected a ready session");
      const other = openTransport({ ...first, relayAttachUrl: SECOND_ROUTE });
      const active = openTransport(first);
      expect(held.session.isClosed()).toBe(false);

      const replacement = await observe("12");
      for (const view of [held, other, active])
        expect(view.session.isClosed()).toBe(true);
      await expect(
        borrowed.sendUnary("host.status", {}, null, undefined),
      ).rejects.toThrow(/superseded/);
      expect(buildTransport(first)).toBeNull();

      const current = openTransport(input(replacement.take(hostId)));
      current.session.start();
      await vi.waitFor(
        () => expect(current.session.isReady()).toBe(true),
        WAIT,
      );
      await observe("7");
      await observe("12");
      borrowed.release();
      held.session.close();
      expect(current.session.isReady()).toBe(true);
      expect(current.session.noiseSuite()).toBe(NOISE_SUITE_V2);
      expect(info).toHaveBeenCalledTimes(1);
    },
    TEST_BUDGET_MS,
  );

  it.each(["before-grant", "grant-mint"] as const)(
    "does not resume a $pause attempt after its captured registration is replaced",
    async (pause) => {
      const { hostId, relay, observe } = registrationFixture();
      const registration = (await observe("7")).take(hostId);

      const paused = Promise.withResolvers<void>();
      const mintStarted = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const completed = Promise.withResolvers<void>();
      const mint = vi.fn(async () => {
        mintStarted.resolve();
        await release.promise;
        completed.resolve();
        return grantResponse("host-token-pq-interplay", 120);
      });
      const fetchMock = stubGrantMint(mint);
      const sockets: string[] = [];
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        ...(pause === "before-grant"
          ? {
              beforeGrant: async () => {
                paused.resolve();
                await release.promise;
                completed.resolve();
                return true;
              },
            }
          : {}),
        webSocketFactory: {
          create: (url, priority) => {
            sockets.push(url);
            return relay.factory.create(url, priority);
          },
        },
      };
      const held = openTransport(input);
      held.session.start();
      if (pause === "before-grant") await paused.promise;
      else await mintStarted.promise;

      await observe("12");
      expect(held.session.isClosed()).toBe(true);
      release.resolve();
      await completed.promise;
      if (pause === "grant-mint")
        await expect(fetchMock.mock.results[0]?.value).resolves.toBeInstanceOf(
          Response,
        );
      else expect(fetchMock).not.toHaveBeenCalled();

      expect(sockets).toEqual([]);
      expect(relay.attachGrants).toEqual([]);
      expect(relay.openBearers).toEqual([]);
      expect(buildTransport(input)).toBeNull();
    },
  );

  it.each(["terminal", "revalidate"] as const)(
    "retires a ready $policy session and publishes the readiness loss at a higher revision with unchanged keys",
    async (policy) => {
      const { hostId, relay, observe, info } = registrationFixture();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const registration = (await observe("7")).take(hostId);
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        streamRegistry: cursorStreamRegistry,
        registration,
        auth:
          policy === "revalidate"
            ? { revalidateForReconnect: () => Promise.resolve("rejected") }
            : null,
      };
      const held = openTransport(input);
      held.session.start();
      await vi.waitFor(() => expect(held.session.isReady()).toBe(true), WAIT);
      const streamStatuses: string[] = [];
      const stream = held.session.subscribe("cursor.subscribe", {
        cursor: null,
      });
      stream.onStatusChange((status) => streamStatuses.push(status));
      stream.onServerFrame(() => undefined);
      await vi.waitFor(
        () => expect(relay.subscribeStreamIds).toHaveLength(1),
        WAIT,
      );
      expect(hasReadyRemoteSession(hostId)).toBe(true);
      const readyChanges: number[] = [];
      const unsubscribe = subscribeRemoteSessionReadiness(() => {
        readyChanges.push(1);
      });
      try {
        await observe("12");
        await vi.waitFor(
          () => expect(readyChanges.length).toBeGreaterThan(0),
          WAIT,
        );
        wakeHeldRemoteSessions("test-resume", {
          probeFirst: false,
          wakeProbe: null,
        });

        expect(held.session.isClosed()).toBe(true);
        expect(streamStatuses.at(-1)).toBe("closed");
        expect(hasReadyRemoteSession(hostId)).toBe(false);
        expect(relay.attachGrants).toHaveLength(1);
        expect(info).not.toHaveBeenCalled();
        await expect(
          held.session.sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          ),
        ).rejects.toThrow();
        expect(buildTransport(input)).toBeNull();
      } finally {
        unsubscribe();
      }
    },
  );

  it.each([
    { policy: "terminal", phase: "pending" },
    { policy: "terminal", phase: "lingering" },
    { policy: "revalidate", phase: "pending" },
    { policy: "revalidate", phase: "lingering" },
  ] as const)(
    "retires a $phase $policy session at a higher registration revision",
    async ({ policy, phase }) => {
      const { hostId, relay, observe } = registrationFixture();
      const registration = (await observe("7")).take(hostId);
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        auth:
          policy === "revalidate"
            ? { revalidateForReconnect: () => Promise.resolve("rejected") }
            : null,
      };
      const mint = Promise.withResolvers<Response>();
      const mintStarted = Promise.withResolvers<void>();
      const fetchMock = stubGrantMint(() => {
        mintStarted.resolve();
        return mint.promise;
      });
      const sockets: string[] = [];
      const view = openTransport({
        ...input,
        webSocketFactory: {
          create: (url, priority) => {
            sockets.push(url);
            return relay.factory.create(url, priority);
          },
        },
      });
      view.session.start();
      if (phase === "pending") {
        await mintStarted.promise;
      } else {
        mint.resolve(grantResponse("host-token-pq-interplay", 120));
        await vi.waitFor(() => expect(view.session.isReady()).toBe(true), WAIT);
        view.session.close();
        expect(view.session.isClosed()).toBe(false);
      }

      await observe("12");
      expect(view.session.isClosed()).toBe(true);
      expect(hasReadyRemoteSession(hostId)).toBe(false);
      expect(buildTransport(input)).toBeNull();
      if (phase === "pending") {
        mint.resolve(grantResponse("host-token-pq-interplay", 120));
        await expect(fetchMock.mock.results[0]?.value).resolves.toBeInstanceOf(
          Response,
        );
        expect(sockets).toEqual([]);
        expect(relay.attachGrants).toEqual([]);
      }
    },
  );

  it.each([
    { change: "S-only with the accepted K supplied", kind: "s" },
    { change: "K-only", kind: "k" },
    { change: "pending floor with K omitted", kind: "pending" },
  ] as const)(
    "retires a held session for an authorized $change registration",
    async ({ kind }) => {
      const { hostId, relay, observe, owner, registry, authority } =
        registrationFixture();
      const nextRelay = new FakeRelayHost();
      const registration = (await observe("7")).take(hostId);
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
      };
      const held = openTransport(input);
      held.session.start();
      await vi.waitFor(() => expect(held.session.isReady()).toBe(true), WAIT);

      const next = {
        ...keyedRow(kind === "k" ? relay : nextRelay, hostId),
        owner,
        registrationRevision: "12",
        pqPublicKey:
          kind === "s"
            ? relay.hostPqPublicKeyWire
            : kind === "pending"
              ? null
              : pqKeyWire("registration-k-replacement"),
      };
      const observed = await observeDirectory(registry, [next], {
        authority,
        current: () => true,
        info: vi.fn(),
      });

      expect(held.session.isClosed()).toBe(true);
      expect(observed.hosts).toHaveLength(kind === "pending" ? 0 : 1);
      expect(hasReadyRemoteSession(hostId)).toBe(false);
      expect(buildTransport(input)).toBeNull();
    },
  );

  it(
    "withholds a paused grant when its registration authority is withdrawn without a key change",
    async () => {
      const { hostId, relay, owner, registry } = registrationFixture();
      let allowed = true;
      const authority = {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => allowed,
      };
      const registration = (
        await observeDirectory(
          registry,
          [{ ...keyedRow(relay, hostId), owner, registrationRevision: "7" }],
          { authority, current: () => true, info: vi.fn() },
        )
      ).take(hostId);
      const mint = Promise.withResolvers<Response>();
      const mintStarted = Promise.withResolvers<void>();
      const fetchMock = stubGrantMint(() => {
        mintStarted.resolve();
        return mint.promise;
      });
      const sockets: string[] = [];
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        webSocketFactory: {
          create: (url, priority) => {
            sockets.push(url);
            return relay.factory.create(url, priority);
          },
        },
      };
      const view = openTransport(input);
      view.session.start();
      await mintStarted.promise;
      allowed = false;
      mint.resolve(grantResponse("host-token-pq-interplay", 120));
      await vi.waitFor(() => expect(view.session.isClosed()).toBe(true), WAIT);

      expect(hasReadyRemoteSession(hostId)).toBe(false);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(sockets).toEqual([]);
      expect(relay.attachGrants).toEqual([]);
      expect(relay.openBearers).toEqual([]);
      expect(input.hostTokens.current(owner.id, hostId)).toBeNull();
    },
    TEST_BUDGET_MS,
  );

  it("keeps a healthy first-K attachment and requires hybrid on the next dial", async () => {
    const { hostId, relay, owner, registry, authority } = registrationFixture();
    const observe = (pqPublicKey: string | null) =>
      observeDirectory(
        registry,
        [
          {
            ...keyedRow(relay, hostId),
            owner,
            registrationRevision: "7",
            pqPublicKey,
          },
        ],
        { authority, current: () => true, info: vi.fn() },
      );
    const initial = await observe(null);
    const input = (
      hostPqPublicKey: string | null,
      registration: RemoteRegistration,
    ): TransportInput => ({
      ...transportInput(relay, hostId, hostPqPublicKey),
      registration,
    });
    const keyless = openTransport(input(null, initial.take(hostId)));
    keyless.session.start();
    await vi.waitFor(() => expect(keyless.session.isReady()).toBe(true), WAIT);

    const hybridRead = await observe(relay.hostPqPublicKeyWire);
    expect(hybridRead.hosts).toHaveLength(1);
    expect(keyless.session.isReady()).toBe(true);
    expect(keyless.session.noiseSuite()).toBe(NOISE_SUITE_V1);

    const hybrid = openTransport(
      input(relay.hostPqPublicKeyWire, hybridRead.take(hostId)),
    );
    hybrid.session.start();
    await vi.waitFor(() => expect(hybrid.session.isReady()).toBe(true), WAIT);
    expect(hybrid.session.noiseSuite()).toBe(NOISE_SUITE_V2);
    expect(keyless.session.isReady()).toBe(true);
  });

  it("keeps an equivalent S encoding at the same revision with its ready session", async () => {
    const { hostId, relay, owner, registry, authority } = registrationFixture();
    const row = {
      ...keyedRow(relay, hostId),
      owner,
      registrationRevision: "7",
    };
    const registration = (
      await observeDirectory(registry, [row], {
        authority,
        current: () => true,
        info: vi.fn(),
      })
    ).take(hostId);
    const input: TransportInput = {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      registration,
    };
    const held = openTransport(input);
    held.session.start();
    await vi.waitFor(() => expect(held.session.isReady()).toBe(true), WAIT);

    const equivalent = await observeDirectory(
      registry,
      [{ ...row, publicKey: row.publicKey.toUpperCase() }],
      { authority, current: () => true, info: vi.fn() },
    );

    expect(equivalent.hosts).toHaveLength(1);
    expect(held.session.isReady()).toBe(true);
    expect(held.session.isClosed()).toBe(false);
  });

  it(
    "does not send the sign-in retry after registration replacement during refresh",
    async () => {
      const { hostId, relay, observe } = registrationFixture();
      const registration = (await observe("7")).take(hostId);
      const refreshing = Promise.withResolvers<void>();
      const releaseRefresh = Promise.withResolvers<"rotated">();
      const refreshed = Promise.withResolvers<void>();
      const fetchMock = stubGrantMint(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: "sign-in rejected" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        auth: {
          revalidateForReconnect: () => {
            refreshing.resolve();
            return releaseRefresh.promise.finally(() => refreshed.resolve());
          },
        },
      };
      const view = openTransport(input);
      view.session.start();
      await refreshing.promise;

      await observe("12");
      expect(view.session.isClosed()).toBe(true);
      releaseRefresh.resolve("rotated");
      await refreshed.promise;
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(relay.attachGrants).toEqual([]);
      expect(relay.openBearers).toEqual([]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not resume a shorter-grant retry after registration replacement",
    async () => {
      const { hostId, relay, observe, owner } = registrationFixture();
      const registration = (await observe("7")).take(hostId);
      const sockets: string[] = [];
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
        webSocketFactory: {
          create: (url, priority) => {
            sockets.push(url);
            return relay.factory.create(url, priority);
          },
        },
      };
      const nowSeconds = Math.floor(Date.now() / 1_000);
      const heldToken = {
        token: unsignedJwt({
          iat: nowSeconds,
          exp: nowSeconds + 3_600,
          tokenVersion: 1,
          sharingGeneration: 1,
        }),
        expiresAtMs: (nowSeconds + 3_600) * 1_000,
      };
      expect(
        await input.hostTokens.adopt(
          owner.id,
          hostId,
          heldToken,
          input.hostTokens.era(owner.id),
          () => true,
        ),
      ).toBe(true);

      const retryStarted = Promise.withResolvers<void>();
      const releaseRetry = Promise.withResolvers<Response>();
      let mints = 0;
      const shortToken = unsignedJwt({
        iat: nowSeconds,
        exp: nowSeconds + 60,
        tokenVersion: 1,
        sharingGeneration: 1,
      });
      const fetchMock = stubGrantMint(() => {
        mints += 1;
        if (mints === 1) return Promise.resolve(grantResponse(shortToken, 60));
        retryStarted.resolve();
        return releaseRetry.promise;
      });
      const view = openTransport(input);
      view.session.start();
      await retryStarted.promise;

      await observe("12");
      expect(view.session.isClosed()).toBe(true);
      releaseRetry.resolve(grantResponse("host-token-pq-interplay", 120));
      await expect(fetchMock.mock.results[1]?.value).resolves.toBeInstanceOf(
        Response,
      );

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sockets).toEqual([]);
      expect(relay.attachGrants).toEqual([]);
      expect(relay.openBearers).toEqual([]);
      expect(input.hostTokens.current(owner.id, hostId)).toEqual(heldToken);
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not send OPEN when registration changes while OPEN encryption is paused",
    async () => {
      const { hostId, relay, observe } = registrationFixture();
      const registration = (await observe("7")).take(hostId);

      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const sealed = Promise.withResolvers<void>();
      const encrypt = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, frame: Uint8Array) {
          if (frame[1] === MuxFrameType.OPEN) {
            reached.resolve();
            await release.promise;
          }
          try {
            return await encrypt.call(this, frame);
          } finally {
            if (frame[1] === MuxFrameType.OPEN) sealed.resolve();
          }
        },
      );
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
      };
      const view = openTransport(input);
      view.session.start();
      await reached.promise;
      await observe("12");
      expect(view.session.isClosed()).toBe(true);
      release.resolve();
      await sealed.promise;

      expect(relay.openBearers).toEqual([]);
      expect(relay.clientFrames).toEqual([]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not adopt or send a credential whose renewal save outlives its registration",
    async () => {
      vi.useFakeTimers();
      // So each fake step waits for the handshake it drives, on any machine.
      countWebCrypto();
      const { hostId, relay, observe, owner } = registrationFixture();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const registration = (await observe("7")).take(hostId);
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        registration,
      };
      const saving = Promise.withResolvers<void>();
      const releaseSave = Promise.withResolvers<void>();
      const saveFinished = Promise.withResolvers<void>();
      let saves = 0;
      let mints = 0;
      stubGrantMint(() => {
        mints += 1;
        return Promise.resolve(
          grantResponse(
            mints === 1 ? "initial-host-token" : "renewed-host-token",
            120,
          ),
        );
      });
      const adopt = input.hostTokens.adoptWithSignal;
      if (adopt === undefined) throw new Error("expected a signalled save");
      const persist = adopt.bind(input.hostTokens);
      vi.spyOn(input.hostTokens, "adoptWithSignal").mockImplementation(
        async (...args) => {
          saves += 1;
          if (saves === 2) {
            saving.resolve();
            await releaseSave.promise;
            try {
              return await persist(...args);
            } finally {
              saveFinished.resolve();
            }
          }
          return persist(...args);
        },
      );
      const held = openTransport(input);
      const attached = Promise.withResolvers<void>();
      let hasAttached = false;
      const unsubscribeAttached = held.session.subscribeHostAttached(() => {
        hasAttached = true;
        attached.resolve();
      });
      held.session.start();
      while (!hasAttached) {
        await vi.advanceTimersByTimeAsync(100);
        await settleNoise();
      }
      await attached.promise;
      unsubscribeAttached();
      const initialToken = input.hostTokens.current(owner.id, hostId);
      expect(initialToken?.token).toBe("initial-host-token");
      await advanceFeedingHost(
        () => saves === 2,
        () => relay.sendSignOfLife(),
      );
      await saving.promise;
      // The mint pushed its credential before the save, while current.
      await settleNoise();
      const pushed = [{ bearer: "renewed-host-token" }];
      expect(relay.credentialUpdates).toEqual(pushed);

      await observe("12");
      expect(held.session.isClosed()).toBe(true);
      releaseSave.resolve();
      await saveFinished.promise;
      expect(held.session.isClosed()).toBe(true);
      await settleNoise();
      expect(relay.credentialUpdates).toEqual(pushed);
      expect(input.hostTokens.current(owner.id, hostId)).toEqual(initialToken);
    },
    TEST_BUDGET_MS,
  );

  it("does not build a queued socket after its captured registration is replaced", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const holders = await holdEveryGateSlot();
    const { hostId, relay, observe } = registrationFixture();
    const registration = (await observe("7")).take(hostId);
    const built: string[] = [];
    const input: TransportInput = {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      registration,
      webSocketFactory: createWhatwgStreamWebSocketFactoryWith((url) => {
        built.push(url);
        return new WebSocket(url);
      }),
    };
    const view = openTransport(input);
    view.session.start();
    await vi.waitFor(() => expect(hostDialGate.stats().queued).toBe(1), WAIT);

    await observe("12");
    holders[0]?.fireOpen();
    await vi.waitFor(() => expect(view.session.isClosed()).toBe(true), WAIT);
    expect(built).toEqual([]);
    expect(buildTransport(input)).toBeNull();
  });

  it("keeps the pending K floor through a delayed null and completes only at its revision", async () => {
    const { hostId, relay, owner, registry, authority } = registrationFixture();
    const nextRelay = new FakeRelayHost();
    const observe = (
      rowRelay: FakeRelayHost,
      registrationRevision: string,
      pqPublicKey: string | null,
    ) =>
      observeDirectory(
        registry,
        [
          {
            ...keyedRow(rowRelay, hostId),
            owner,
            registrationRevision,
            pqPublicKey,
          },
        ],
        { authority, current: () => true, info: vi.fn() },
      );
    const input = (
      rowRelay: FakeRelayHost,
      registration: RemoteRegistration,
      pqPublicKey: string | null,
    ): TransportInput => ({
      ...transportInput(rowRelay, hostId, pqPublicKey),
      registration,
    });
    const initial = (await observe(relay, "7", relay.hostPqPublicKeyWire)).take(
      hostId,
    );
    const old = openTransport(input(relay, initial, relay.hostPqPublicKeyWire));
    old.session.start();
    await vi.waitFor(() => expect(old.session.isReady()).toBe(true), WAIT);

    const pending = await observe(nextRelay, "15", null);
    expect(pending.hosts).toEqual([]);
    expect(old.session.isClosed()).toBe(true);
    expect(
      buildTransport(input(relay, initial, relay.hostPqPublicKeyWire)),
    ).toBeNull();

    const delayed = await observe(relay, "11", relay.hostPqPublicKeyWire);
    expect(delayed.hosts).toEqual([]);
    expect(
      buildTransport(transportInput(relay, hostId, relay.hostPqPublicKeyWire)),
    ).toBeNull();

    const completed = await observe(
      nextRelay,
      "15",
      nextRelay.hostPqPublicKeyWire,
    );
    expect(completed.hosts).toHaveLength(1);
    const current = openTransport(
      input(nextRelay, completed.take(hostId), nextRelay.hostPqPublicKeyWire),
    );
    current.session.start();
    await vi.waitFor(() => expect(current.session.isReady()).toBe(true), WAIT);
    expect(current.session.noiseSuite()).toBe(NOISE_SUITE_V2);
    expect(old.session.isClosed()).toBe(true);
  });

  it.each([
    {
      pairing: "an entry with K and a host that answers both",
      hostId: "host-keyed-new",
      releasedResponder: false,
      givesK: true,
      message0Bytes: NOISE_V2_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V2,
    },
    {
      pairing: "an entry without K and a host that answers both",
      hostId: "host-keyless-new",
      releasedResponder: false,
      givesK: false,
      message0Bytes: NOISE_V1_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V1,
    },
    {
      pairing: "an entry without K and a released host",
      hostId: "host-keyless-released",
      releasedResponder: true,
      givesK: false,
      message0Bytes: NOISE_V1_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V1,
    },
  ])(
    "opens a session for $pairing",
    async ({ hostId, releasedResponder, givesK, message0Bytes, suite }) => {
      const relay = new FakeRelayHost();
      relay.releasedResponder = releasedResponder;
      const { session } = openTransport(
        transportInput(
          relay,
          hostId,
          givesK ? relay.hostPqPublicKeyWire : null,
        ),
      );

      session.start();

      await vi.waitFor(() => {
        expect(session.isReady()).toBe(true);
      }, WAIT);
      expect(session.noiseSuite()).toBe(suite);
      expect(relay.firstMessageLengths).toEqual([message0Bytes]);
      expect(relay.errors).toEqual([]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "never falls back to NK when the host cannot answer the hybrid handshake",
    async () => {
      const relay = new FakeRelayHost();
      relay.releasedResponder = true;
      const { session } = openTransport(
        transportInput(relay, "host-keyed-released", relay.hostPqPublicKeyWire),
      );

      session.start();

      // Past the first failure: the redial is the one a fallback would use.
      await vi.waitFor(() => {
        expect(relay.firstMessageLengths.length).toBeGreaterThanOrEqual(2);
      }, WAIT);
      expect(new Set(relay.firstMessageLengths)).toEqual(
        new Set([NOISE_V2_MESSAGE0_BYTES]),
      );
      expect(session.isReady()).toBe(false);
      expect(session.noiseSuite()).toBeNull();
    },
    TEST_BUDGET_MS,
  );
});

function keyedRow(relay: FakeRelayHost, hostId: string): HostListItem {
  return {
    hostId,
    publicKey: toHex(relay.hostStaticPublicKey),
    pqPublicKey: relay.hostPqPublicKeyWire,
    displayName: null,
    platform: null,
    kind: "personal",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

/** An evidence reporter that records every dial outcome it is told. */
function recordDialOutcomes() {
  const outcomes: string[] = [];
  const evidence: TransportEvidenceReporter = {
    ...NO_TRANSPORT_EVIDENCE,
    reportDialSuccess: () => outcomes.push("success"),
    reportDialRefusal: () => outcomes.push("refusal"),
    reportDialHostAbsent: () => outcomes.push("host-absent"),
    reportDialTimeout: () => outcomes.push("timeout"),
    reportDialIndeterminate: () => outcomes.push("indeterminate"),
  };
  return { evidence, outcomes };
}

/** Runs `seconds` of fake time, letting handshake work finish between steps. */
async function advanceSettling(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    await settleNoise();
  }
}

/** Advances fake time until `done`, at most one minute of it. */
async function advanceUntilSettled(done: () => boolean): Promise<void> {
  for (let step = 0; step < 600 && !done(); step += 1) {
    await vi.advanceTimersByTimeAsync(100);
    await settleNoise();
  }
  expect(done()).toBe(true);
}

function installStore(
  relay: FakeRelayHost,
  pq: Pick<HostKeyPinStore, "read" | "readPq" | "pinPq">,
) {
  const staticKey = toHex(relay.hostStaticPublicKey);
  const onMismatch = vi.fn();
  installHostKeyPinStore({
    store: {
      read: pq.read,
      pin: () => Promise.resolve(staticKey),
      readPq: pq.readPq,
      readAllPq: () => Promise.reject(new Error("no shared reading")),
      pinPq: pq.pinPq,
      describeLocation: () => "test",
    },
    onMismatch,
    onPinWriteFailed: () => undefined,
  });
  return onMismatch;
}

describe("a local K check that ends an attempt before it dials", () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
  });

  afterEach(resetSharedState);

  it.each(["mismatch", "timeout", "cancellation"] as const)(
    "mints nothing, dials nothing and reports no outcome when the first stored-K read ends in %s",
    async (outcome) => {
      const relay = new FakeRelayHost();
      const fetchMock = stubGrantMint(() =>
        Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
      );
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      const onMismatch = installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const hostId = `host-pending-read-${outcome}`;
      const { evidence, outcomes } = recordDialOutcomes();
      const cancelled = new AbortController();
      vi.useFakeTimers();
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      const { session } = openTransport({
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        evidence,
        mintSignal: cancelled.signal,
      });

      session.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).not.toHaveBeenCalled();
      if (outcome === "mismatch") {
        stored.resolve(pqKeyWire("stored-before-this-launch"));
        await expect(admission).resolves.toEqual([]);
        expect(onMismatch).toHaveBeenCalledTimes(1);
      }
      if (outcome === "timeout") {
        await vi.advanceTimersByTimeAsync(RELAY_DIAL_TIMEOUT_MS);
      }
      if (outcome === "cancellation") cancelled.abort();

      // A mismatch closes the session on the losing K before the grant provider
      // resumes; otherwise the provider's own answer ends the attempt.
      await vi.waitFor(() => {
        if (outcome === "mismatch") expect(session.isClosed()).toBe(true);
        else {
          expect(warnings.join("\n")).toContain("host identity unavailable");
        }
      });
      await settleNoise();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(relay.attachGrants).toEqual([]);
      expect(outcomes).toEqual([]);
      expect(session.terminalFatal()).toBeNull();
    },
  );

  it("opens no socket when the key stops being admitted while the grant is minted", async () => {
    const relay = new FakeRelayHost();
    const mint = Promise.withResolvers<Response>();
    const fetchMock = stubGrantMint(() => mint.promise);
    let storedStaticKey = toHex(relay.hostStaticPublicKey);
    installStore(relay, {
      read: () => Promise.resolve(storedStaticKey),
      readPq: () => Promise.resolve(null),
      pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
    });
    const hostId = "host-gate-lost-during-mint";
    const { evidence, outcomes } = recordDialOutcomes();
    const { session } = openTransport({
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      evidence,
    });
    session.start();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }, WAIT);

    // A registry read now disagrees with the stored S: it refuses the host
    // without closing anything, so only the check after the mint can stop it.
    storedStaticKey = "cd".repeat(32);
    await expect(applyHostKeyPins([keyedRow(relay, hostId)])).resolves.toEqual(
      [],
    );
    expect(session.isClosed()).toBe(false);
    mint.resolve(grantResponse("host-token-pq-interplay", 120));

    await vi.waitFor(() => {
      expect(warnings.join("\n")).toContain("host identity unavailable");
    }, WAIT);
    expect(relay.attachGrants).toEqual([]);
    expect(outcomes).toEqual([]);
    expect(session.isClosed()).toBe(false);
  });
});

describe("a first K write that loses to another stored K", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    countWebCrypto();
  });

  afterEach(resetSharedState);

  async function admitWithPendingWrite(relay: FakeRelayHost, hostId: string) {
    const write = Promise.withResolvers<string>();
    const writeStarted = Promise.withResolvers<void>();
    installStore(relay, {
      read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
      readPq: () => Promise.resolve(null),
      pinPq: () => {
        writeStarted.resolve();
        return write.promise;
      },
    });
    await applyHostKeyPins([keyedRow(relay, hostId)]);
    await writeStarted.promise;
    return () => write.resolve(pqKeyWire("another-process"));
  }

  it("closes a ready session and refuses to build another", async () => {
    const relay = new FakeRelayHost();
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    const hostId = "host-write-lost-ready";
    const loseWrite = await admitWithPendingWrite(relay, hostId);
    const input = transportInput(relay, hostId, relay.hostPqPublicKeyWire);
    const { session } = openTransport(input);
    session.start();
    await vi.waitFor(() => {
      expect(session.isReady()).toBe(true);
    }, WAIT);

    loseWrite();

    await vi.waitFor(() => {
      expect(session.isClosed()).toBe(true);
    }, WAIT);
    expect(buildTransport(input)).toBeNull();
    expect(relay.attachGrants).toHaveLength(1);
  });

  it("closes a session still waiting for its grant, which never dials", async () => {
    const relay = new FakeRelayHost();
    const mint = Promise.withResolvers<Response>();
    const fetchMock = stubGrantMint(() => mint.promise);
    const hostId = "host-write-lost-pending";
    const loseWrite = await admitWithPendingWrite(relay, hostId);
    const { session } = openTransport(
      transportInput(relay, hostId, relay.hostPqPublicKeyWire),
    );
    session.start();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }, WAIT);

    loseWrite();
    await vi.waitFor(() => {
      expect(session.isClosed()).toBe(true);
    }, WAIT);
    const answer = grantResponse("host-token-pq-interplay", 120);
    const read = vi.spyOn(answer, "json");
    mint.resolve(answer);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    }, WAIT);
    await settleNoise();

    expect(relay.attachGrants).toEqual([]);
    expect(relay.firstMessageLengths).toEqual([]);
  });
});

describe("retiring a session whose key can no longer be dialed", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    countWebCrypto();
  });

  afterEach(resetSharedState);

  it("closes an open stream when K is learned, and gives a later subscriber a closed one", async () => {
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const hostId = "host-stream-retired";
    const { session } = openTransport({
      ...transportInput(relay, hostId, null),
      streamRegistry: cursorStreamRegistry,
    });
    session.start();
    const live: string[] = [];
    const stream = session.subscribe("cursor.subscribe", { cursor: null });
    stream.onStatusChange((status) => live.push(status));
    // A stream opens on the first server frame its consumer takes.
    stream.onServerFrame(() => undefined);
    await vi.waitFor(() => {
      expect(relay.subscribeStreamIds).toHaveLength(1);
    }, WAIT);
    await relay.sendStreamFrame(
      relay.subscribeStreamIds[0] ?? 0,
      { kind: "snapshot", hasBinaryPayload: false },
      null,
      QosClass.INTERACTIVE,
    );
    await vi.waitFor(() => {
      expect(live.at(-1)).toBe("open");
    }, WAIT);

    applyHostPqKeySignal({
      kind: "held",
      hostId,
      publicKey: toHex(relay.hostStaticPublicKey),
      pqPublicKey: relay.hostPqPublicKeyWire,
    });

    expect(live.at(-1)).toBe("closed");
    const late: string[] = [];
    session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange((status) => late.push(status));
    await settleNoise();
    expect(late).toEqual(["closed"]);
    expect(relay.subscribeStreamIds).toHaveLength(1);
  });

  it("closes a held session that a re-acquire of its own route had displaced", async () => {
    const relay = new FakeRelayHost();
    const socketCloses: Array<() => number> = [];
    const input: TransportInput = {
      ...transportInput(
        relay,
        "host-displaced-held",
        relay.hostPqPublicKeyWire,
      ),
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: {
        create: (url, priority) => {
          const socket = relay.factory.create(url, priority);
          const close = vi.spyOn(socket, "close");
          socketCloses.push(() => close.mock.calls.length);
          return socket;
        },
      },
    };
    const held = openTransport(input);
    held.session.start();
    await vi.waitFor(() => {
      expect(held.session.isReady()).toBe(true);
    }, WAIT);
    openTransport({
      ...input,
      relayAttachUrl: "wss://other-relay.invalid/attach",
    });
    openTransport(input);

    applyHostPqKeySignal({
      kind: "conflict",
      hostId: input.hostId,
      publicKey: toHex(relay.hostStaticPublicKey),
    });

    expect(held.session.isClosed()).toBe(true);
    expect(socketCloses.map((count) => count())).toEqual([1]);
    held.session.subscribe("cursor.subscribe", { cursor: null });
    await settleNoise();
    expect(relay.subscribeStreamIds).toEqual([]);
  });

  it.each([
    { late: "another K", offered: pqKeyWire("stale-route-key") },
    { late: "no K", offered: null },
  ])(
    "keeps the stored winner when a view offering $late arrives during the first stored-K read",
    async ({ offered }) => {
      const relay = new FakeRelayHost();
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const hostId = `host-winner-then-${offered === null ? "keyless" : "stale"}`;
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      const winner = openTransport(
        transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      );
      const late = openTransport(transportInput(relay, hostId, offered));
      expect(winner.session.isClosed()).toBe(false);
      winner.session.start();
      late.session.start();

      stored.resolve(relay.hostPqPublicKeyWire);
      await expect(admission).resolves.toHaveLength(1);

      await vi.waitFor(() => {
        expect(winner.session.isReady()).toBe(true);
      }, WAIT);
      expect(late.session.isClosed()).toBe(true);
      expect(relay.firstMessageLengths).toEqual([NOISE_V2_MESSAGE0_BYTES]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "reads the row no further for a view another route has superseded",
    async () => {
      const relay = new FakeRelayHost();
      relay.decideOpen = (_bearer, openIndex) =>
        relay.openAuthz[openIndex] === null
          ? { kind: "ack" }
          : { kind: "fatal", details: RELEASED_REFUSAL };
      let rowReads = 0;
      const input: TransportInput = {
        ...transportInput(
          relay,
          "host-superseded-row-reads",
          relay.hostPqPublicKeyWire,
        ),
        opensReleasedWay: () => true,
        confirmRow: () => {
          rowReads += 1;
          return Promise.resolve();
        },
      };
      const held = openTransport(input);
      held.session.start();
      await vi.waitFor(() => {
        expect(held.session.isReady()).toBe(true);
      }, WAIT);
      // While the view is current, a redial does read the row.
      const readsWhenReady = rowReads;
      relay.dropCurrentConnection();
      await vi.waitFor(() => {
        expect(rowReads).toBeGreaterThan(readsWhenReady);
        expect(held.session.isReady()).toBe(true);
      }, WAIT);

      openTransport({
        ...input,
        relayAttachUrl: "wss://other-relay.invalid/attach",
      });
      const readsWhenSuperseded = rowReads;
      vi.useFakeTimers();
      relay.dropCurrentConnection();
      await advanceSettling(90);

      expect(rowReads).toBe(readsWhenSuperseded);
    },
    TEST_BUDGET_MS,
  );

  it("opens no socket and records no outcome when superseded while the handshake is being prepared", async () => {
    const relay = new FakeRelayHost();
    const prepared = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const begin = NoiseChannel.begin.bind(NoiseChannel);
    vi.spyOn(NoiseChannel, "begin").mockImplementation(async (...args) => {
      const channel = await begin(...args);
      prepared.resolve();
      await release.promise;
      return channel;
    });
    const { evidence, outcomes } = recordDialOutcomes();
    const input: TransportInput = {
      ...transportInput(
        relay,
        "host-superseded-in-begin",
        relay.hostPqPublicKeyWire,
      ),
      evidence,
    };
    const held = openTransport(input);
    held.session.start();
    await prepared.promise;

    openTransport({
      ...input,
      relayAttachUrl: "wss://other-relay.invalid/attach",
    });
    release.resolve();
    await settleNoise();

    expect(relay.attachGrants).toEqual([]);
    expect(outcomes).toEqual([]);
  });
});

describe("a released sign-in attach during the first stored-K read", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    countWebCrypto();
  });

  afterEach(resetSharedState);

  /** A released host: refuses the host-only token's `authz`, takes a sign-in. */
  function releasedHost(): FakeRelayHost {
    const relay = new FakeRelayHost();
    relay.decideOpen = (_bearer, openIndex) =>
      relay.openAuthz[openIndex] === null
        ? { kind: "ack" }
        : { kind: "fatal", details: RELEASED_REFUSAL };
    return relay;
  }

  function releasedInput(
    relay: FakeRelayHost,
    hostId: string,
    row: { released: boolean },
    confirmRow: () => Promise<void>,
  ): TransportInput {
    return {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      opensReleasedWay: () => row.released,
      confirmRow,
    };
  }

  it.each([
    { read: "finds the row still the person's", stillReleased: true },
    { read: "finds the row moved off", stillReleased: false },
  ])(
    "reads the row first and sends the sign-in only if it allows, when that read $read",
    async ({ stillReleased }) => {
      const hostId = `host-released-pending-${stillReleased}`;
      const row = { released: true };
      // The host takes the sign-in once, so this process remembers it does.
      const first = releasedHost();
      const earlier = openTransport(
        releasedInput(first, hostId, row, () => Promise.resolve()),
      );
      earlier.session.start();
      await vi.waitFor(() => {
        expect(earlier.session.isReady()).toBe(true);
      }, WAIT);
      expect(first.openBearers).toEqual(["", "bearer-token"]);
      retireAllRemoteSessions();
      clearHostKeyPinStore();

      const relay = releasedHost();
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      let rowReads = 0;
      const { session } = openTransport(
        releasedInput(relay, hostId, row, () => {
          rowReads += 1;
          row.released = stillReleased;
          return Promise.resolve();
        }),
      );
      session.start();
      await settleNoise();
      stored.resolve(relay.hostPqPublicKeyWire);
      await expect(admission).resolves.toHaveLength(1);

      await vi.waitFor(() => {
        expect(relay.openBearers.length).toBeGreaterThanOrEqual(1);
      }, WAIT);
      expect(rowReads).toBeGreaterThanOrEqual(1);
      expect(relay.openBearers[0]).toBe(stillReleased ? "bearer-token" : "");
    },
    TEST_BUDGET_MS,
  );
});

describe("a leg already under way when its session is superseded", () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    countWebCrypto();
  });

  afterEach(async () => {
    resetSharedState();
    // The fake socket reports no close of its own: hand its slot back here.
    for (const native of FakeNativeWebSocket.instances.splice(0)) {
      native.fireClose(1006, "test-cleanup");
    }
    await vi.waitFor(() => {
      expect(hostDialGate.stats()).toMatchObject({
        connecting: 0,
        queued: 0,
      });
    });
  });

  function withheldLines(hostId: string): string[] {
    return warnings.filter((line) =>
      line.includes(
        `(host ${hostId}) withheld an attach: host identity unavailable - retrying in 1000ms`,
      ),
    );
  }

  it("blocks a queued legacy socket at the first numbered baseline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const holders = await holdEveryGateSlot();
    const relay = new FakeRelayHost();
    const hostId = "host-first-number";
    const queued = Promise.withResolvers<void>();
    const native = vi.fn((url: string) => new WebSocket(url));
    const gated = createWhatwgStreamWebSocketFactoryWith(native);
    const held = openTransport({
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      webSocketFactory: {
        create(url, priority) {
          const wire = gated.create(url, priority);
          queued.resolve();
          return wire;
        },
      },
    });
    held.session.start();
    await queued.promise;
    expect(hostDialGate.stats().queued).toBe(1);
    const registry = hostRegistryUrl("https://authn.invalid");
    // Hold only the notice. The store and native gate run normally.
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const notices: Array<() => void> = [];
    vi.spyOn(memoryRegistrations, "settle").mockImplementationOnce(
      (scope, offers, info, committed, progress) =>
        settle(
          scope,
          offers,
          info,
          (ids) => notices.push(() => committed(ids)),
          progress,
        ),
    );
    const userId = BEARER_SOURCE.identity.userId;
    const issue = new DirectoryIssue(
      registry,
      {
        authority: {
          userId,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: vi.fn(),
      },
      false,
    );
    try {
      await issue.accept([
        {
          ...keyedRow(relay, hostId),
          owner: { kind: "user", id: userId },
          registrationRevision: "12",
        },
      ]);
      expect(
        memoryRegistrations.get(registry, hostId)?.accepted
          .registrationRevision,
      ).toBe("12");
      expect(notices).toHaveLength(1);
      expect(hostDialGate.stats().queued).toBe(1);
      holders[0]?.fireOpen();
      expect(hostDialGate.stats().queued).toBe(0);
      expect(native).not.toHaveBeenCalled();
    } finally {
      issue.finish();
      for (const notify of notices) notify();
    }
  });

  it("never builds the socket of a leg still queued for a dial slot", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const holders = await holdEveryGateSlot();
    const relay = new FakeRelayHost();
    const hostId = "host-superseded-while-queued";
    const built: string[] = [];
    const { evidence, outcomes } = recordDialOutcomes();
    const input: TransportInput = {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      evidence,
      webSocketFactory: createWhatwgStreamWebSocketFactoryWith((url) => {
        built.push(url);
        return new WebSocket(url);
      }),
    };
    const held = openTransport(input);
    held.session.start();
    await advanceUntilSettled(() => hostDialGate.stats().queued === 1);

    openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
    holders[0]?.fireOpen();
    await advanceSettling(0);
    // The withheld retry ends the superseded session, with no verdict.
    await advanceSettling(5);

    expect(built).toEqual([]);
    expect(outcomes).toEqual([]);
    expect(withheldLines(hostId)).toHaveLength(1);
    expect(held.session.isClosed()).toBe(true);
    expect(held.session.terminalFatal()).toBeNull();
  });

  /** Every dial slot taken, so each leg started after this queues. */
  async function holdTheGate(): Promise<{
    readonly built: string[];
    readonly factory: IStreamWebSocketFactory;
    readonly freeOneSlot: () => void;
  }> {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const holders = await holdEveryGateSlot();
    const built: string[] = [];
    return {
      built,
      factory: createWhatwgStreamWebSocketFactoryWith((url) => {
        built.push(url.split("?")[0] ?? url);
        return new WebSocket(url);
      }),
      freeOneSlot: () => holders[0]?.fireOpen(),
    };
  }

  /** A transport of its own host and route, through the gate. */
  function gated(
    name: string,
    factory: IStreamWebSocketFactory,
  ): TransportInput {
    const relay = new FakeRelayHost();
    return {
      ...transportInput(relay, `host-${name}`, relay.hostPqPublicKeyWire),
      relayAttachUrl: `wss://${name}.invalid/attach`,
      webSocketFactory: factory,
    };
  }

  /** Starts a view and waits for its leg to join the dial-slot queue. */
  async function queueLeg(input: TransportInput) {
    const queued = hostDialGate.stats().queued;
    const view = openTransport(input);
    view.session.start();
    await advanceUntilSettled(() => hostDialGate.stats().queued === queued + 1);
    return view;
  }

  it.each(["released", "refreshed"] as const)(
    "checks the queued grant's own lease after another mint (%s)",
    async (mode) => {
      const gate = await holdTheGate();
      const sessions = await import("../remote-session");
      const constructors = vi.spyOn(sessions, "RemoteSession");
      const input = gated("lease", gate.factory);
      let token = "first";
      const original = {
        identity: BEARER_SOURCE.identity,
        getBearerToken: () => token,
      };
      let source: OpenFrameBearerSource = original;
      await queueLeg({
        ...input,
        get bearerSource() {
          return source;
        },
      });
      const options = constructors.mock.calls[0]?.[0];
      if (!options || !("grantProvider" in options))
        throw new Error("Missing relay session");
      token = mode === "released" ? "" : "refreshed";
      if (mode === "released") source = BEARER_SOURCE;
      const { processReleasedHosts } = await import("../../released-sign-on");
      const next = await options.grantProvider(
        {
          owner: processReleasedHosts.currentInstance(input.hostId),
          spend: async () => "spent",
        },
        { current: () => true, leg: "admitted" },
      );
      expect(next.kind).toBe("ok");
      gate.freeOneSlot();
      await advanceUntilSettled(() => hostDialGate.stats().queued === 0);
      expect(gate.built).toEqual(
        mode === "released" ? [] : [input.relayAttachUrl],
      );
    },
  );

  it("hands an acquire whose sweep started a newer route a closed view that dials nothing", async () => {
    const gate = await holdTheGate();
    const base: TransportInput = {
      ...gated("overtaken", gate.factory),
      streamRegistry: cursorStreamRegistry,
    };
    const queued = await queueLeg(base);
    // The queued leg's withdrawal tells its stream, whose handler acquires a
    // newer route for the host: what a sweep sets off.
    const siblings: RemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >[] = [];
    let acquiring = false;
    queued.session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange(() => {
        if (acquiring) return;
        acquiring = true;
        siblings.push(openTransport({ ...base, relayAttachUrl: SECOND_ROUTE }));
      });
    const grantsBefore = vi.mocked(fetch).mock.calls.length;

    const lost = openTransport({
      ...base,
      relayAttachUrl: "wss://third-relay.invalid/attach",
    });

    expect(lost.session.isClosed()).toBe(true);
    expect(lost.session.terminalFatal()).toBeNull();
    expect(siblings).toHaveLength(1);
    expect(siblings[0]?.session.isClosed()).toBe(false);
    lost.session.start();
    await advanceSettling(2);
    expect(vi.mocked(fetch).mock.calls.length).toBe(grantsBefore);
    expect(gate.built).not.toContain("wss://third-relay.invalid/attach");
    const fresh = openTransport({ ...base, relayAttachUrl: SECOND_ROUTE });
    expect(fresh.session.isClosed()).toBe(false);
    expect(siblings[0]?.session.isClosed()).toBe(false);

    lost.session.close();
    fresh.session.close();
    siblings[0]?.session.close();
    queued.session.close();
    await advanceSettling(60);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { sweep: "retireAllRemoteSessions", retire: retireAllRemoteSessions },
    {
      sweep: "retireRemoteSessionsExcept(null)",
      retire: () => retireRemoteSessionsExcept(null),
    },
  ])(
    "$sweep dials no queued leg of the sessions it retires",
    async ({ retire }) => {
      const gate = await holdTheGate();
      const dialing = await queueLeg(gated("sweep-dialing", gate.factory));
      const queued = await queueLeg(gated("sweep-queued", gate.factory));
      gate.freeOneSlot();
      await advanceUntilSettled(() => gate.built.length === 1);

      retire();
      await advanceSettling(5);

      expect(gate.built).toEqual(["wss://sweep-dialing.invalid/attach"]);
      expect(dialing.session.isClosed()).toBe(true);
      expect(queued.session.isClosed()).toBe(true);
    },
  );

  it("retireRemoteSessionsExcept withdraws only the retired user's queued legs", async () => {
    const gate = await holdTheGate();
    const kept: OpenFrameBearerSource = {
      getBearerToken: () => "bearer-token",
      identity: { userId: "user-kept" },
    };
    const dialing = await queueLeg(gated("departed-dialing", gate.factory));
    const queued = await queueLeg(gated("departed-queued", gate.factory));
    const staying = await queueLeg({
      ...gated("staying-queued", gate.factory),
      bearerSource: kept,
    });
    gate.freeOneSlot();
    await advanceUntilSettled(() => gate.built.length === 1);

    const retired = retireRemoteSessionsExcept("user-kept");
    await advanceSettling(5);

    expect(retired).toEqual(["host-departed-dialing", "host-departed-queued"]);
    expect(gate.built).toEqual([
      "wss://departed-dialing.invalid/attach",
      "wss://staying-queued.invalid/attach",
    ]);
    expect(dialing.session.isClosed()).toBe(true);
    expect(queued.session.isClosed()).toBe(true);
    expect(staying.session.isClosed()).toBe(false);
  });

  it("dials no retired leg when a withdrawn session's listener releases the dialing one", async () => {
    const gate = await holdTheGate();
    const kept: OpenFrameBearerSource = {
      getBearerToken: () => "bearer-token",
      identity: { userId: "user-kept" },
    };
    const named = (name: string): TransportInput => ({
      ...gated(name, gate.factory),
      streamRegistry: cursorStreamRegistry,
    });
    const dialing = await queueLeg(named("reentrant-dialing"));
    const listening = await queueLeg(named("reentrant-listening"));
    await queueLeg(named("reentrant-queued"));
    await queueLeg({ ...named("reentrant-kept"), bearerSource: kept });
    gate.freeOneSlot();
    await advanceUntilSettled(() => gate.built.length === 1);
    let releases = 0;
    listening.session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange(() => {
        releases += 1;
        dialing.session.close();
      });
    expect(releases).toBe(0);

    retireRemoteSessionsExcept("user-kept");
    await advanceSettling(5);

    expect(releases).toBeGreaterThan(0);
    expect(gate.built).toEqual([
      "wss://reentrant-dialing.invalid/attach",
      "wss://reentrant-kept.invalid/attach",
    ]);
  });

  it("dials no superseded leg when a withdrawn session's listener frees a dial slot", async () => {
    const gate = await holdTheGate();
    const durable: TransportInput = {
      ...gated("superseded-batch", gate.factory),
      streamRegistry: cursorStreamRegistry,
    };
    const listening = await queueLeg(durable);
    await queueLeg({
      ...durable,
      auth: { revalidateForReconnect: () => Promise.resolve("rejected") },
    });
    let frees = 0;
    listening.session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange(() => {
        frees += 1;
        gate.freeOneSlot();
      });
    expect(frees).toBe(0);

    openTransport({ ...durable, relayAttachUrl: SECOND_ROUTE });
    await advanceSettling(5);

    expect(frees).toBeGreaterThan(0);
    expect(gate.built).toEqual([]);
  });

  it("dials no retired leg when the sweep runs in the turn the first one's socket is built", async () => {
    const gate = await holdTheGate();
    const kept: OpenFrameBearerSource = {
      getBearerToken: () => "bearer-token",
      identity: { userId: "user-kept" },
    };
    await queueLeg(gated("same-turn-first", gate.factory));
    await queueLeg(gated("same-turn-second", gate.factory));
    await queueLeg({
      ...gated("same-turn-kept", gate.factory),
      bearerSource: kept,
    });

    gate.freeOneSlot();
    // No await between: the sweep runs before the gate's grant is observed.
    expect(gate.built).toEqual(["wss://same-turn-first.invalid/attach"]);
    retireRemoteSessionsExcept("user-kept");
    await advanceSettling(5);

    expect(gate.built).toEqual([
      "wss://same-turn-first.invalid/attach",
      "wss://same-turn-kept.invalid/attach",
    ]);
  });

  it("superseding two keep-warm sessions together dials neither's queued leg", async () => {
    const gate = await holdTheGate();
    const durable = gated("lingering", gate.factory);
    // The same route under the other recovery policy: a second, parallel entry.
    const oneShot: TransportInput = {
      ...durable,
      auth: { revalidateForReconnect: () => Promise.resolve("rejected") },
    };
    const dialing = await queueLeg(durable);
    const queued = await queueLeg(oneShot);
    dialing.session.close();
    queued.session.close();
    gate.freeOneSlot();
    await advanceUntilSettled(() => gate.built.length === 1);
    expect(queued.session.isClosed()).toBe(false);

    openTransport({ ...durable, relayAttachUrl: SECOND_ROUTE });
    await advanceSettling(5);

    expect(gate.built).toEqual(["wss://lingering.invalid/attach"]);
    expect(dialing.session.isClosed()).toBe(true);
    expect(queued.session.isClosed()).toBe(true);
  });

  /** A held view over a relay socket whose client closes are counted. */
  function heldView(relay: FakeRelayHost, hostId: string) {
    const socketCloses: Array<() => number> = [];
    const parksEnded: string[] = [];
    const parksReported: string[] = [];
    const { evidence, outcomes } = recordDialOutcomes();
    const input: TransportInput = {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      streamRegistry: cursorStreamRegistry,
      evidence: {
        ...evidence,
        reportDialHostAbsent: (hostId, attemptId, parkId, transportKind) => {
          parksReported.push(parkId);
          evidence.reportDialHostAbsent(
            hostId,
            attemptId,
            parkId,
            transportKind,
          );
        },
        reportHostAbsenceEnded: (_hostId, parkId) => parksEnded.push(parkId),
      },
      webSocketFactory: {
        create: (url, priority) => {
          const socket = relay.factory.create(url, priority);
          const close = vi.spyOn(socket, "close");
          socketCloses.push(() => close.mock.calls.length);
          return socket;
        },
      },
    };
    const view = openTransport(input);
    view.session.start();
    return {
      view,
      outcomes,
      parksEnded,
      parksReported,
      closes: () => socketCloses.map((count) => count()),
      supersede: () =>
        openTransport({ ...input, relayAttachUrl: SECOND_ROUTE }),
    };
  }

  it("ends a superseded held session's parked leg without reporting the host absent again", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    relay.hostAvailable = false;
    const hostId = "host-superseded-while-parked";
    const held = heldView(relay, hostId);
    await advanceUntilSettled(() => held.outcomes.length > 0);
    expect(held.outcomes).toEqual(["host-absent"]);

    held.supersede();
    expect(held.view.session.isClosed()).toBe(false);
    // Past several of the park's re-report intervals.
    await advanceSettling((NOISE_HANDSHAKE_TIMEOUT_MS * 3) / 1_000);

    expect(held.closes()).toEqual([1]);
    expect(held.parksReported).toHaveLength(1);
    expect(held.parksEnded).toEqual(held.parksReported);
    expect(held.outcomes).toEqual(["host-absent"]);
    expect(withheldLines(hostId)).toHaveLength(1);
    // The withheld retry ends it.
    expect(held.view.session.isClosed()).toBe(true);
    expect(held.view.session.terminalFatal()).toBeNull();
  });

  it("leaves a superseded held session's admitted leg alone", async () => {
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const held = heldView(relay, "host-superseded-admitted");
    await vi.waitFor(() => {
      expect(held.view.session.isReady()).toBe(true);
    }, WAIT);

    held.supersede();
    held.view.session.subscribe("cursor.subscribe", { cursor: null });

    await vi.waitFor(() => {
      expect(relay.subscribeStreamIds).toHaveLength(1);
    }, WAIT);
    expect(held.closes()).toEqual([0]);
    held.view.session.close();
    expect(held.view.session.isClosed()).toBe(true);
  });

  it("pushes no credential for an attempt refused while its token is saved", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
    const input = transportInput(
      relay,
      "host-stale-after-save",
      relay.hostPqPublicKeyWire,
    );
    const refuse = registryRefusal(relay, input);
    const saving = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<void>();
    let saves = 0;
    const adopt = input.hostTokens.adoptWithSignal;
    if (adopt === undefined) throw new Error("expected a signalled save");
    const save = adopt.bind(input.hostTokens);
    vi.spyOn(input.hostTokens, "adoptWithSignal").mockImplementation(
      async (...args) => {
        saves += 1;
        if (saves === 2) {
          saving.resolve();
          await saved.promise;
        }
        return save(...args);
      },
    );
    const pushed = vi.spyOn(RemoteSession.prototype, "notifyBearerRotated");
    const { session } = openTransport(input);
    session.start();
    await advanceUntilSettled(() => session.isReady());
    await advanceFeedingHost(
      () => saves === 2,
      () => relay.sendSignOfLife(),
    );
    await saving.promise;
    const pushesWhileSaving = pushed.mock.calls.length;

    await refuse();
    saved.resolve();
    await advanceSettling(1);

    expect(pushed.mock.calls.length).toBe(pushesWhileSaving);
  });

  it("closes a held session superseded after its re-auth grant was last checked, and sends no re-auth", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const { evidence, outcomes } = recordDialOutcomes();
    const input: TransportInput = {
      ...transportInput(
        relay,
        "host-superseded-after-reauth-mint",
        relay.hostPqPublicKeyWire,
      ),
      streamRegistry: cursorStreamRegistry,
      evidence,
    };
    // Counted from the re-auth's mint: the grant provider checks the identity
    // four times after it, and the session once more before it sends.
    let checksSinceMint: number | null = null;
    let mints = 0;
    stubGrantMint(() => {
      mints += 1;
      if (mints === 2) checksSinceMint = 0;
      return Promise.resolve(grantResponse("host-token-pq-interplay", 120));
    });
    const check = hostKeyPins.acceptHostPqKeyForDial;
    vi.spyOn(hostKeyPins, "acceptHostPqKeyForDial").mockImplementation(
      (...args) => {
        if (checksSinceMint !== null) {
          checksSinceMint += 1;
          if (checksSinceMint === 4) {
            openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
          }
        }
        return check(...args);
      },
    );
    const held = openTransport(input);
    held.session.start();
    await advanceUntilSettled(() => held.session.isReady());
    const statuses: string[] = [];
    held.session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange((status) => statuses.push(status));

    await advanceFeedingHost(
      () => held.session.isClosed(),
      () => relay.sendSignOfLife(),
    );

    expect(mints).toBe(2);
    expect(held.session.terminalFatal()).toBeNull();
    expect(statuses.at(-1)).toBe("closed");
    expect(
      relay.relayControlFrames.filter((frame) => frame.includes("reauth")),
    ).toEqual([]);
    expect(outcomes).toEqual(["success"]);
    const next = openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
    next.session.start();
    await advanceUntilSettled(() => next.session.isReady());
  });

  it("closes a held session superseded while its handshake is prepared, and opens nothing", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    const hostId = "host-superseded-during-begin";
    const prepared = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const begin = NoiseChannel.begin.bind(NoiseChannel);
    vi.spyOn(NoiseChannel, "begin").mockImplementationOnce(async (s, k) => {
      const channel = await begin(s, k);
      prepared.resolve();
      await release.promise;
      return channel;
    });
    const { evidence, outcomes } = recordDialOutcomes();
    const input: TransportInput = {
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      evidence,
    };
    const held = openTransport(input);
    held.session.start();
    await prepared.promise;
    // The handshake is begun before the socket is built, so the leg is
    // superseded after the grant's check and before the socket's.
    openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
    release.resolve();

    // No timer has run: the retry is a second away, and not what ends it.
    await settleNoise();
    expect(held.session.isClosed()).toBe(true);
    expect(held.session.terminalFatal()).toBeNull();
    expect(relay.attachGrants).toEqual([]);
    expect(relay.openBearers).toEqual([]);
    expect(outcomes).toEqual([]);
  });

  it("keeps retrying when only the keys are refused at the grant, and ends nothing", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    const mint = Promise.withResolvers<Response>();
    stubGrantMint(() => mint.promise);
    const hostId = "host-keys-refused-at-grant";
    const refuse = registryRefusal(
      relay,
      transportInput(relay, hostId, relay.hostPqPublicKeyWire),
    );
    const { session } = openTransport(
      transportInput(relay, hostId, relay.hostPqPublicKeyWire),
    );
    session.start();
    await advanceUntilSettled(() => vi.mocked(fetch).mock.calls.length === 1);

    await refuse();
    mint.resolve(grantResponse("host-token-pq-interplay", 120));
    await advanceSettling(5);

    expect(session.isClosed()).toBe(false);
    expect(relay.attachGrants).toEqual([]);
    expect(
      warnings.filter((line) =>
        line.includes(`(host ${hostId}) withheld an attach`),
      ),
    ).toHaveLength(1);
  });

  it("ends a superseded held session at its first withheld re-auth", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const mint = stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    const input: TransportInput = {
      ...transportInput(
        relay,
        "host-superseded-at-reauth",
        relay.hostPqPublicKeyWire,
      ),
      streamRegistry: cursorStreamRegistry,
    };
    const held = openTransport(input);
    held.session.start();
    await advanceUntilSettled(() => held.session.isReady());
    const statuses: string[] = [];
    held.session
      .subscribe("cursor.subscribe", { cursor: null })
      .onStatusChange((status) => statuses.push(status));
    const successor = { ...input, relayAttachUrl: SECOND_ROUTE };
    openTransport(successor);
    const minted = mint.mock.calls.length;

    await advanceFeedingHost(
      () => held.session.isClosed(),
      () => relay.sendSignOfLife(),
    );

    expect(mint.mock.calls.length).toBe(minted);
    expect(held.session.terminalFatal()).toBeNull();
    expect(statuses.at(-1)).toBe("closed");
    expect(
      relay.relayControlFrames.filter((frame) => frame.includes("reauth")),
    ).toEqual([]);
    const next = openTransport(successor);
    next.session.start();
    await advanceUntilSettled(() => next.session.isReady());
  });

  // One row per way the open is stopped. Superseding withdraws the leg at
  // once; a registry refusal closes nothing, so the leg stays current and one
  // of the two guards in front of the wire has to meet it.
  /** The stored S changes under the session, which refuses it. */
  function registryRefusal(
    relay: FakeRelayHost,
    input: TransportInput,
  ): () => Promise<void> {
    let storedStaticKey = toHex(relay.hostStaticPublicKey);
    installStore(relay, {
      read: () => Promise.resolve(storedStaticKey),
      readPq: () => Promise.resolve(null),
      pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
    });
    return async (): Promise<void> => {
      storedStaticKey = "cd".repeat(32);
      await expect(
        applyHostKeyPins([keyedRow(relay, input.hostId)]),
      ).resolves.toEqual([]);
    };
  }

  /** Holds the host's handshake reply; the open's seal is not held. */
  function holdReply(
    reached: () => void,
    release: Promise<void>,
  ): () => Promise<void> {
    const read = NoiseChannel.prototype.readResponderMessage;
    vi.spyOn(NoiseChannel.prototype, "readResponderMessage").mockImplementation(
      async function (this: NoiseChannel, message1: Uint8Array) {
        reached();
        await release;
        return read.call(this, message1);
      },
    );
    return () => Promise.resolve();
  }

  it.each([
    {
      lost: "superseded while the host's handshake reply is read",
      holdAt: holdReply,
      arrange:
        (_relay: FakeRelayHost, input: TransportInput) => (): Promise<void> => {
          openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
          return Promise.resolve();
        },
      openSeals: 0,
    },
    {
      lost: "refused by a registry read while the host's reply is read",
      holdAt: holdReply,
      arrange: registryRefusal,
      openSeals: 0,
    },
    {
      lost: "refused by a registry read while its open is sealed",
      holdAt:
        (reached: () => void, release: Promise<void>) => (): Promise<void> => {
          reached();
          return release;
        },
      arrange: registryRefusal,
      openSeals: 1,
    },
  ])(
    "sends no open on a leg $lost, and closes it",
    async ({ holdAt, arrange, openSeals }) => {
      const relay = new FakeRelayHost();
      const hostId = "host-superseded-before-open";
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const beforeOpenSeal = holdAt(reached.resolve, release.promise);
      let sealedOpens = 0;
      const seal = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, muxFrame: Uint8Array) {
          if (muxFrame[1] === MuxFrameType.OPEN) {
            sealedOpens += 1;
            await beforeOpenSeal();
          }
          return seal.call(this, muxFrame);
        },
      );
      const socketCloses: Array<() => number> = [];
      // Every binary write on any leg, as the client made it: the relay's own
      // records miss one that arrives after the socket closed.
      const binaryWrites: number[] = [];
      const { evidence, outcomes } = recordDialOutcomes();
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        evidence,
        webSocketFactory: {
          create: (url, priority) => {
            const socket = relay.factory.create(url, priority);
            const close = vi.spyOn(socket, "close");
            socketCloses.push(() => close.mock.calls.length);
            const send = socket.send.bind(socket);
            vi.spyOn(socket, "send").mockImplementation((data) => {
              if (typeof data !== "string") binaryWrites.push(data.byteLength);
              send(data);
            });
            return socket;
          },
        },
      };
      const loseAdmission = arrange(relay, input);
      const held = openTransport(input);
      held.session.start();
      await reached.promise;

      await loseAdmission();
      release.resolve();

      // Either the open goes out, or the attach is withheld.
      await vi.waitFor(() => {
        expect(
          relay.openBearers.length + withheldLines(hostId).length,
        ).toBeGreaterThan(0);
      }, WAIT);
      await settleNoise();
      expect(binaryWrites).toEqual([NOISE_V2_MESSAGE0_BYTES]);
      expect(relay.openBearers).toEqual([]);
      expect(withheldLines(hostId)).toHaveLength(1);
      expect(relay.clientFrames).toEqual([]);
      expect(socketCloses.map((count) => count())).toEqual([1]);
      expect(outcomes).toEqual([]);
      expect(sealedOpens).toBe(openSeals);
      expect(held.session.isClosed()).toBe(false);
    },
  );
});

describe("a first stored-K read that stays pending", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubGrantMint(() =>
      Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
    );
    countWebCrypto();
  });

  afterEach(resetSharedState);

  it.each([
    { read: "times out", settle: false },
    { read: "completes", settle: true },
  ])(
    "ends a session superseded while the read stalls at its first refusal, when the wait $read",
    async ({ settle }) => {
      vi.useFakeTimers();
      const relay = new FakeRelayHost();
      const fetchMock = stubGrantMint(() =>
        Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
      );
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const hostId = `host-superseded-while-read-${settle ? "completes" : "stalls"}`;
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      const { evidence, outcomes } = recordDialOutcomes();
      const input: TransportInput = {
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        evidence,
      };
      const held = openTransport(input);
      held.session.start();
      await advanceSettling(0);
      openTransport({ ...input, relayAttachUrl: SECOND_ROUTE });
      expect(held.session.isClosed()).toBe(false);

      if (settle) {
        stored.resolve(relay.hostPqPublicKeyWire);
        await expect(admission).resolves.toHaveLength(1);
      } else {
        // To the read's deadline and no further: the withheld retry is a
        // second later, and is not what ends the session.
        await vi.advanceTimersByTimeAsync(RELAY_DIAL_TIMEOUT_MS);
        await settleNoise();
      }

      expect(held.session.isClosed()).toBe(true);
      expect(held.session.terminalFatal()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(relay.attachGrants).toEqual([]);
      expect(outcomes).toEqual([]);
    },
  );

  it("keeps no reaction per timed-out attempt, and still wakes the live one", async () => {
    vi.useFakeTimers();
    const relay = new FakeRelayHost();
    const stored = Promise.withResolvers<string | null>();
    const readStarted = Promise.withResolvers<void>();
    installStore(relay, {
      read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
      readPq: () => {
        readStarted.resolve();
        return stored.promise;
      },
      pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
    });
    const hostId = "host-read-stays-pending";
    const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
    await readStarted.promise;
    const settled = firstHostPqRead(hostId, toHex(relay.hostStaticPublicKey));
    if (settled === null) throw new Error("expected a pending read");
    const reactions = vi.spyOn(settled, "then");
    const { session } = openTransport(
      transportInput(relay, hostId, relay.hostPqPublicKeyWire),
    );
    session.start();
    // Several attempts time out on the read.
    await advanceSettling(60);

    expect(reactions).toHaveBeenCalledTimes(1);
    stored.resolve(relay.hostPqPublicKeyWire);
    await expect(admission).resolves.toHaveLength(1);
    await advanceUntilSettled(() => session.isReady());
    expect(relay.firstMessageLengths).toEqual([NOISE_V2_MESSAGE0_BYTES]);
  });
});

describe("withheld attaches and the reconnect schedule", () => {
  afterEach(resetSharedState);

  it(
    "counts only the real failed dial after several withheld ones",
    async () => {
      const warnings: string[] = [];
      const recoveries: string[] = [];
      vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
        warnings.push(args.map(String).join(" "));
      });
      vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
        recoveries.push(args.map(String).join(" "));
      });
      countWebCrypto();
      const relay = new FakeRelayHost();
      relay.releasedResponder = true;
      const mint = stubGrantMint(() =>
        Promise.resolve(grantResponse("host-token-pq-interplay", 120)),
      );
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const hostId = "host-withheld-then-failed";
      const aboutHost = (lines: readonly string[]): string[] =>
        lines.filter((line) => line.includes(`host ${hostId})`));
      vi.useFakeTimers();
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      const { session } = openTransport(
        transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      );
      session.start();
      // Several reads time out, each one a withheld attach.
      await advanceSettling(60);
      expect(mint).not.toHaveBeenCalled();
      const withheldLines = aboutHost(warnings).length;

      stored.resolve(relay.hostPqPublicKeyWire);
      await expect(admission).resolves.toHaveLength(1);
      await advanceUntilSettled(() => relay.firstMessageLengths.length === 1);
      await advanceUntilSettled(
        () => aboutHost(warnings).length > withheldLines,
      );
      const retryInMs = /retrying in (\d+)ms/.exec(
        aboutHost(warnings)[withheldLines] ?? "",
      )?.[1];
      expect(Number(retryInMs)).toBeLessThanOrEqual(
        RECONNECT_INITIAL_BACKOFF_MS,
      );

      relay.releasedResponder = false;
      await advanceUntilSettled(() => session.isReady());
      // The recovery line follows the connection's stable dwell.
      await advanceUntilSettled(() => aboutHost(recoveries).length > 0);
      expect(aboutHost(recoveries).join("\n")).toContain(
        "recovered after 1 consecutive failures",
      );
    },
    TEST_BUDGET_MS,
  );
});
