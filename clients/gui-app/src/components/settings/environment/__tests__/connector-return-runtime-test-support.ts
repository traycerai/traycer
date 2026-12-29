import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, onTestFinished, vi } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import * as catalogue from "@traycer/protocol/environment/connector-catalogue";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { retireSignedOutConnections } from "../connector-return-broker";
import { UnifiedConnectorConnectMount } from "../unified-connector-connect-mount";
import type { TeamEnvironmentCloudResponses } from "./team-environment-cloud-handlers";
import {
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";

/** Exercise first sign-in with the PagerDuty app open to new accounts. */
export function offerPagerDuty(): void {
  const offered = catalogue.connectorOffered;
  const offer = vi
    .spyOn(catalogue, "connectorOffered")
    .mockImplementation((id) => id === "pagerduty" || offered(id));
  onTestFinished(() => offer.mockRestore());
}

const TEAM_ENVIRONMENT_PATH = "/api/v3/environments/env-a";
const RETURNS_PATH = `${TEAM_ENVIRONMENT_PATH}/connector-returns`;
/** The family the projected test session carries; the harness's own token has none. */
const TEST_SESSION_FAMILY = "test-session-family";
export const WIRE_PHASE_ID = "22222222-2222-4222-8222-222222222222";
export const LAUNCH_PATH = "/connect/launch";
export const WIRE_LAUNCH_NONCE = "A".repeat(43);

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A syntactic session token naming a family and its issue; its signature is never checked. */
function familyBearingToken(familyId: string, issue: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ familyId, iat: issue }));
  return `${header}.${payload}.signature`;
}

/** A store private to one mount and keyed by the sign-in scope that wrote it. */
class ScopedReturnStore implements ConnectorReturnStore {
  private readonly records = new Map<
    string,
    {
      readonly scope: ConnectorAttemptScope;
      readonly record: ConnectorAttemptRecord;
    }
  >();
  private static slot(scope: ConnectorAttemptScope, attemptId: string): string {
    return JSON.stringify([scope.userId, scope.familyId, attemptId]);
  }
  save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    this.records.set(ScopedReturnStore.slot(scope, record.attemptId), {
      scope: { ...scope },
      record: structuredClone(record),
    });
    return Promise.resolve();
  }
  remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    this.records.delete(ScopedReturnStore.slot(scope, attemptId));
    return Promise.resolve();
  }
  restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter(
          (held) =>
            held.scope.userId === scope.userId &&
            held.scope.familyId === scope.familyId,
        )
        .map((held) => structuredClone(held.record)),
    );
  }
  saved(): ConnectorAttemptRecord[] {
    return [...this.records.values()].map((held) =>
      structuredClone(held.record),
    );
  }
}

/** The harness's runner with the connector-return surface the mount reads. */
interface RecordingConnectorRunner {
  readonly runner: IRunnerHost;
  readonly store: ScopedReturnStore;
  /** Launch nonces the mount handed to the system browser, in order. */
  readonly opened: string[];
  /** The path of each launch it opened, in order. */
  readonly launchPaths: string[];
  /** Settles when the mount first publishes the attempts it owns. */
  readonly firstOwners: Promise<void>;
  /** A delivery to the handler the mount holds, as the platform sends it. */
  readonly receive: (delivery: ConnectorReturnDelivery) => void;
}

function recordingConnectorRunner(
  base: IRunnerHost,
  launch: ConnectorReturnWireOptions["launch"],
): RecordingConnectorRunner {
  const store = new ScopedReturnStore();
  const opened: string[] = [];
  const launchPaths: string[] = [];
  const first = Promise.withResolvers<void>();
  const handlers = new Set<(delivery: ConnectorReturnDelivery) => void>();
  const runner = new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connectorReturnStore") return store;
      if (property === "connectorReturnScheme") return "traycer-dev";
      if (property === "setConnectorReturnOwners") return () => first.resolve();
      if (property === "onConnectorReturn")
        return (
          handler: (delivery: ConnectorReturnDelivery) => void,
        ): Disposable => {
          handlers.add(handler);
          return { dispose: () => void handlers.delete(handler) };
        };
      if (property === "openExternalLink")
        return async (url: string): Promise<void> => {
          if (launch === "rejects")
            return Promise.reject(new Error("The browser did not open."));
          const launched = new URL(url);
          launchPaths.push(launched.pathname);
          opened.push(launched.hash.slice(1));
          if (typeof launch === "function") await launch();
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
  return {
    runner,
    store,
    opened,
    launchPaths,
    firstOwners: first.promise,
    receive: (delivery) => {
      for (const handler of handlers) handler(delivery);
    },
  };
}

export interface ConnectorRuntimeFixture {
  /** Launch nonces the app opened in the system browser, in order. */
  readonly opened: string[];
  /** The path of each launch it opened, in order. */
  readonly launchPaths: string[];
  /** Attempts the private store holds for the bound sign-in. */
  readonly saved: () => ConnectorAttemptRecord[];
  /** Stores an attempt for the bound sign-in, as an earlier window left it. */
  readonly persist: (record: ConnectorAttemptRecord) => Promise<void>;
  /** The browser's return, handed to the mount as the platform delivers it. */
  readonly receive: (delivery: ConnectorReturnDelivery) => void;
  /** Replaces the session's token with a later one for the same person and family. */
  readonly refreshSession: () => Promise<void>;
}

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const end of mounted.splice(0)) end();
});

/**
 * Mounts the real connector-return mount over the harness's own sign-in, once
 * that sign-in carries a session family, and waits for it to publish its first
 * owners. A page rendered afterwards with the same wrapper starts through it.
 */
export async function mountConnectorReturnRuntime(
  harness: Pick<TeamPageHarness, "auth" | "runnerHost" | "Wrapper">,
  launch: ConnectorReturnWireOptions["launch"],
): Promise<ConnectorRuntimeFixture> {
  await teamPageSignedIn();
  const { profile, contextMetadata } = useAuthStore.getState();
  const projectSession = (issue: number) =>
    harness.auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: familyBearingToken(TEST_SESSION_FAMILY, issue),
      profile,
      contextMetadata,
      signedOutCause: null,
    });
  await projectSession(1);
  expect(harness.auth.chosenSignIn().sessionFamily).toBe(TEST_SESSION_FAMILY);
  const recording = recordingConnectorRunner(harness.runnerHost, launch);
  const view = render(
    createElement(
      RunnerHostContext.Provider,
      { value: recording.runner },
      createElement(UnifiedConnectorConnectMount),
    ),
    { wrapper: harness.Wrapper },
  );
  await act(async () => {
    await recording.firstOwners;
  });
  mounted.push(() => {
    view.unmount();
    // Owners outlive the mount, so the sign-in ends before they are retired.
    act(() => useAuthStore.setState({ status: "unverified" }));
    retireSignedOutConnections();
  });
  const { userId } = harness.auth.chosenSignIn();
  if (userId === null) throw new Error("The sign-in names no user.");
  const scope = { userId, familyId: TEST_SESSION_FAMILY };
  return {
    opened: recording.opened,
    launchPaths: recording.launchPaths,
    saved: () => recording.store.saved(),
    persist: (record) => recording.store.save(scope, record),
    receive: recording.receive,
    refreshSession: () => act(() => projectSession(2)),
  };
}

export interface WireCall {
  readonly provider: string;
  /** The attempt the call names: its body for prepare and start, its path afterwards. */
  readonly attemptId: string | null;
  readonly body: Record<string, unknown>;
}

type WireAnswer = EnvironmentTransportAnswer;
type MaybeAnswer = WireAnswer | Promise<WireAnswer | null> | null;

export interface ConnectorReturnWireOptions {
  /** The environment whose connect-return routes are served. */
  readonly environmentPath: string;
  readonly providers: readonly string[];
  readonly fixedMcpCatalogueIds: readonly string[];
  /** Answers the capability read; null serves `providers` and `fixedMcpCatalogueIds`. */
  readonly capabilities: (() => WireAnswer) | null;
  /** Answers a prepare; null accepts it. May hold the answer. */
  readonly prepare: ((call: WireCall) => MaybeAnswer) | null;
  /** Answers a start; null opens the provider's own authorization page. */
  readonly start: ((call: WireCall) => MaybeAnswer) | null;
  /** Answers a status read, preview, cancel, redeem or choose; null reports waiting, or cancelled. */
  readonly attempt: ((call: WireCall, operation: string) => MaybeAnswer) | null;
  /** Whether the system browser opens the launcher, holds, or rejects. */
  readonly launch: "opens" | "rejects" | (() => Promise<void>);
}

const WIRE_PROVIDERS = [
  "slack",
  "discord",
  "linear",
  "gitlab",
  "jira",
  "pagerduty",
  "teams",
  "sentry",
  "github",
  "mcp",
];

const WIRE_DEFAULTS: ConnectorReturnWireOptions = {
  environmentPath: TEAM_ENVIRONMENT_PATH,
  providers: WIRE_PROVIDERS,
  fixedMcpCatalogueIds: catalogue.CONNECTOR_CATALOGUE.filter(
    (entry) => entry.signIn === "browser_fixed_client",
  ).map((entry) => entry.id),
  capabilities: null,
  prepare: null,
  start: null,
  attempt: null,
  launch: "opens",
};

const AUTHORIZATION = new Map<string, { url: string; endpoint: string | null }>(
  [
    [
      "slack",
      {
        url: "https://slack.com/oauth/v2/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "discord",
      {
        url: "https://discord.com/oauth2/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "linear",
      {
        url: "https://linear.app/oauth/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "gitlab",
      {
        url: "https://gitlab.com/oauth/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "jira",
      {
        url: "https://auth.atlassian.com/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "pagerduty",
      {
        url: "https://identity.pagerduty.com/oauth/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "teams",
      {
        url: "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
        endpoint: null,
      },
    ],
    [
      "sentry",
      {
        url: "https://sentry.io/oauth/authorize/?client_id=1",
        endpoint: null,
      },
    ],
    [
      "github",
      {
        url: "https://github.com/login/oauth/authorize?client_id=1",
        endpoint: null,
      },
    ],
    [
      "mcp",
      {
        url: "https://mcp.example.test/authorize?client_id=1",
        endpoint: "https://mcp.example.test/authorize",
      },
    ],
  ],
);

export function wireJson(status: number, body: unknown): WireAnswer {
  return { status, text: JSON.stringify(body) };
}

/** A strict refusal: the status in the body, a stable code, and a reason when one applies. */
export function wireRefusal(
  statusCode: number,
  code: string,
  reason: string | null,
): WireAnswer {
  return wireJson(statusCode, {
    statusCode,
    error: "refused",
    code,
    ...(reason === null ? {} : { reason }),
  });
}

/** The provider's own authorization result, as `start` answers it. */
function wireAuthorize(provider: string) {
  const known = AUTHORIZATION.get(provider);
  if (known === undefined)
    throw new Error(`No authorization page for ${provider}.`);
  return {
    kind: "authorize" as const,
    url: known.url,
    launchNonce: WIRE_LAUNCH_NONCE,
    ...(known.endpoint === null
      ? {}
      : { authorizationEndpoint: known.endpoint }),
  };
}

export function wireEnvelope(
  call: WireCall,
  result: unknown,
  phaseId: string,
): WireAnswer {
  return wireJson(200, {
    attemptId: call.attemptId,
    phaseId,
    expiresAtMs: Date.now() + 600_000,
    result,
  });
}

function bodyRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null
    ? Object.fromEntries(Object.entries(body))
    : {};
}

function callFor(provider: string, body: unknown): WireCall {
  const record = bodyRecord(body);
  const { attemptId } = record;
  return {
    provider,
    attemptId: typeof attemptId === "string" ? attemptId : null,
    body: record,
  };
}

export interface ConnectorReturnWire {
  readonly capabilityReads: () => number;
  readonly prepares: () => readonly WireCall[];
  readonly starts: () => readonly WireCall[];
  /** Answers the status, preview, cancel, redeem, choose and relaunch of an attempt no prepare made. */
  readonly serve: (attemptId: string, provider: string) => void;
  /** Status reads, previews, cancels, redeems, chooses and relaunches of an attempt, in order. */
  readonly attemptCalls: () => ReadonlyArray<{
    readonly operation: string;
    readonly body: Record<string, unknown>;
  }>;
}

const ATTEMPT_OPERATIONS = [
  "status",
  "preview",
  "cancel",
  "redeem",
  "choose",
  "relaunch",
] as const;

/**
 * Serves the authenticated connect-return wire from the harness's cloud: the
 * capability read, a prepare and a start per provider, and each prepared
 * attempt's status, cancel, redeem, choose and relaunch. No legacy connect route is served.
 */
export function installConnectorReturnWire(
  cloudResponses: TeamEnvironmentCloudResponses,
  overrides: Partial<ConnectorReturnWireOptions>,
): ConnectorReturnWire {
  const options = { ...WIRE_DEFAULTS, ...overrides };
  const returnsPath = `${options.environmentPath}/connector-returns`;
  let capabilityReads = 0;
  const prepares: WireCall[] = [];
  const starts: WireCall[] = [];
  const attemptCalls: Array<{
    operation: string;
    body: Record<string, unknown>;
  }> = [];
  const known = new Set<string>();
  cloudResponses.set(`GET ${returnsPath}/capabilities`, () => {
    capabilityReads += 1;
    return (
      options.capabilities?.() ??
      wireJson(200, {
        version: 1,
        providers: options.providers,
        fixedMcpCatalogueIds: options.fixedMcpCatalogueIds,
      })
    );
  });
  function serveAttempt(attemptId: string, provider: string): void {
    if (known.has(attemptId)) return;
    known.add(attemptId);
    let phaseId = WIRE_PHASE_ID;
    for (const operation of ATTEMPT_OPERATIONS) {
      cloudResponses.set(
        `POST ${returnsPath}/${attemptId}/${operation}`,
        async (request: EnvironmentTransportRequest) => {
          const call = { provider, attemptId, body: bodyRecord(request.body) };
          attemptCalls.push({ operation, body: call.body });
          const answer = await options.attempt?.(call, operation);
          if (answer !== null && answer !== undefined) return answer;
          if (operation === "relaunch") {
            phaseId = crypto.randomUUID();
            return wireEnvelope(call, wireAuthorize(provider), phaseId);
          }
          return wireEnvelope(
            call,
            { kind: operation === "cancel" ? "cancelled" : "waiting" },
            phaseId,
          );
        },
      );
    }
  }
  for (const provider of WIRE_PROVIDERS) {
    cloudResponses.set(
      `POST ${returnsPath}/${provider}/prepare`,
      async (request) => {
        const call = callFor(provider, request.body);
        prepares.push(call);
        if (call.attemptId !== null) serveAttempt(call.attemptId, provider);
        const answer = await options.prepare?.(call);
        return (
          answer ??
          wireJson(200, {
            attemptId: call.attemptId,
            expiresAtMs: Date.now() + 60_000,
          })
        );
      },
    );
    cloudResponses.set(
      `POST ${returnsPath}/${provider}/start`,
      async (request) => {
        const call = callFor(provider, request.body);
        starts.push(call);
        const answer = await options.start?.(call);
        return (
          answer ?? wireEnvelope(call, wireAuthorize(provider), WIRE_PHASE_ID)
        );
      },
    );
  }
  return {
    capabilityReads: () => capabilityReads,
    prepares: () => prepares,
    starts: () => starts,
    serve: serveAttempt,
    attemptCalls: () => attemptCalls,
  };
}

/**
 * Serves the wire and mounts the real runtime over it. The page under test
 * renders afterwards with the harness's wrapper, on the same query client.
 */
export async function mountConnectorReturns(
  harness: TeamPageHarness,
  overrides: Partial<ConnectorReturnWireOptions>,
): Promise<{
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
}> {
  const options = { ...WIRE_DEFAULTS, ...overrides };
  const wire = installConnectorReturnWire(harness.cloudResponses, options);
  return {
    wire,
    runtime: await mountConnectorReturnRuntime(harness, options.launch),
  };
}

/**
 * The connect-return requests since `start`, as "METHOD provider/operation" or
 * "METHOD operation": the order a press reached the wire in.
 */
export function connectorReturnSteps(
  harness: TeamPageHarness,
  start: number,
): string[] {
  return harness.cloudRequests.slice(start).flatMap((request) => {
    const path = new URL(request.url).pathname;
    if (!path.startsWith(`${RETURNS_PATH}/`)) return [];
    const parts = path.slice(RETURNS_PATH.length + 1).split("/");
    const label =
      parts.length === 2 && WIRE_PROVIDERS.includes(parts[0] ?? "")
        ? parts.join("/")
        : (parts.at(-1) ?? "");
    return [`${request.method} ${label}`];
  });
}
