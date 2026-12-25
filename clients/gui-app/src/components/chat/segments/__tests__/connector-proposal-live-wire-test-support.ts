import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  ENVIRONMENT_ID,
  VIEWER_ID,
  CATALOGUE_ID,
  proposalDirectory,
  harness,
  servicesAnswer,
  type LiveRender,
  renderLive,
  environmentAnswer,
  expectNoUrlOrReason,
  mountedServicesQuery,
  githubServices,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { expect, vi } from "vitest";
import type {
  EnvironmentConnectorsResponse,
  EnvironmentConnectorSummary,
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import {
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_AUTHORIZE_URL,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  DIRECTORY_URL,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironmentAs,
  type OwnEnvironmentTransportRequest,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

const FAMILY_ID = "test-session-family";
export const PHASE_TWO = "33333333-3333-4333-8333-333333333333";
export const PHASE_THREE = "44444444-4444-4444-8444-444444444444";
// 43 canonical unpadded base64url bytes: the last digit must be one of AEIMQUYcgkosw048.
export const SECOND_NONCE = `${"B".repeat(42)}A`;
export const RECEIPT = "E".repeat(43);
export const OTHER_ATTEMPT_ID = "88888888-8888-4888-8888-888888888888";
const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999998";
const SLACK_GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const UNMATCHED_NOTICE =
  "We couldn't match this return. Open Traycer where you started the connection.";
export const LAUNCH_URL = `https://authn.example.test${LAUNCH_PATH}#${WIRE_LAUNCH_NONCE}`;
export const GITHUB_ACCOUNT = githubAccount(1, {});
export const SLACK_CONNECTED = {
  kind: "connected",
  actionSnapshot: {
    tools: null,
    install: {
      installKey: SLACK_INSTALL_KEY,
      ownershipGeneration: SLACK_GENERATION,
      credentialRevision: 1,
    },
  },
  githubLink: null,
} as const;

const AUTHORIZE_URLS = new Map<string, string>([
  ["slack", "https://slack.com/oauth/v2/authorize?client_id=1"],
  ["discord", "https://discord.com/oauth2/authorize?client_id=1"],
  [
    "teams",
    "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
  ],
  ["github", GITHUB_AUTHORIZE_URL],
]);

function authorizeUrl(provider: string): string {
  const url = AUTHORIZE_URLS.get(provider);
  if (url === undefined)
    throw new Error(`No authorization page for ${provider}`);
  return url;
}

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A syntactic session token naming a family and its issue; its signature is never checked. */
function familyToken(issue: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ id: VIEWER_ID, familyId: FAMILY_ID, iat: issue }),
  );
  return `${header}.${payload}.signature`;
}

/** The mounted runtime needs a sign-in that carries a session family. */
async function signInWithFamily(): Promise<void> {
  harness.runtime?.dispose();
  harness.runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironmentAs(harness.runtime, VIEWER_ID, familyToken(1));
}

/** Replaces the session's token with a later one for the same person and family. */
export async function refreshSession(): Promise<void> {
  const auth = harness.runtime?.auth;
  if (auth === undefined) throw new Error("auth runtime was not started");
  const { profile, contextMetadata } = useAuthStore.getState();
  await act(() =>
    auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: familyToken(2),
      profile,
      contextMetadata,
      signedOutCause: null,
    }),
  );
}

class MemoryReturnStore implements ConnectorReturnStore {
  private readonly records = new Map<
    string,
    {
      readonly scope: ConnectorAttemptScope;
      readonly record: ConnectorAttemptRecord;
    }
  >();

  save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    this.records.set(record.attemptId, {
      scope: { ...scope },
      record: structuredClone(record),
    });
    return Promise.resolve();
  }

  remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    const held = this.records.get(attemptId);
    if (held?.scope.userId === scope.userId) this.records.delete(attemptId);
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

interface RecordingRunner {
  readonly runner: IRunnerHost;
  /** The URLs the mounted runtime handed to the system browser, in order. */
  readonly launchUrls: string[];
  /** Settles when the mount first publishes the attempts it owns. */
  readonly ready: Promise<void>;
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
  readonly saved: () => ConnectorAttemptRecord[];
}

function recordingRunner(): RecordingRunner {
  const store = new MemoryReturnStore();
  const launchUrls: string[] = [];
  const handlers = new Set<(delivery: ConnectorReturnDelivery) => void>();
  const first = Promise.withResolvers<void>();
  const base = new MockRunnerHost({
    signInUrl: "https://authn.example.test/sign-in",
    authnBaseUrl: "https://authn.example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const runner = new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connectorReturnStore") return store;
      if (property === "connectorReturnScheme") return "traycer-dev";
      if (property === "setConnectorReturnOwners") return () => first.resolve();
      if (property === "onConnectorReturn") {
        return (
          handler: (delivery: ConnectorReturnDelivery) => void,
        ): Disposable => {
          handlers.add(handler);
          return { dispose: () => void handlers.delete(handler) };
        };
      }
      if (property === "openExternalLink") {
        return (url: string): Promise<void> => {
          launchUrls.push(url);
          return Promise.resolve();
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
  return {
    runner,
    launchUrls,
    ready: first.promise,
    deliver: (delivery) => {
      for (const handler of handlers) handler(delivery);
    },
    saved: () => store.saved(),
  };
}

interface ReturnCall {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly headers: Headers;
}

/** The connect-return wire as the test serves it; an answer may be a result or a whole response. */
export interface ReturnsWire {
  readonly calls: ReturnCall[];
  readonly providers: readonly string[];
  phaseId: string;
  /** The person's role in a team environment, as its member list answers it. */
  teamRole: "editor" | "viewer";
  /** Holds the environment list until it settles. */
  directoryGate: Promise<void> | null;
  /** Holds the prepare answer until it settles. */
  prepareGate: Promise<void> | null;
  draftExpiresAtMs: () => number;
  /** Holds the start answer until it settles. */
  startGate: Promise<void> | null;
  /** The start's answer, or null for the usual sign-in page. */
  start: (provider: string) => unknown;
  status: () => unknown;
  redeem: () => unknown;
  choose: () => unknown;
  cancel: () => unknown;
}

export function newReturnsWire(providers: readonly string[]): ReturnsWire {
  return {
    calls: [],
    providers,
    phaseId: WIRE_PHASE_ID,
    teamRole: "viewer",
    directoryGate: null,
    prepareGate: null,
    draftExpiresAtMs: () => Date.now() + 60_000,
    startGate: null,
    start: () => null,
    status: () => ({ kind: "waiting" }),
    redeem: () => ({ kind: "pending" }),
    choose: () => ({ kind: "pending" }),
    cancel: () => ({ kind: "cancelled" }),
  };
}

function bodyRecord(body: BodyInit | null): Record<string, unknown> {
  if (typeof body !== "string") return {};
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
}

function attemptIdOf(body: Record<string, unknown>): string {
  return typeof body.attemptId === "string" ? body.attemptId : "";
}

export function refusalResponse(status: number, code: string): Response {
  return jsonResponse(status, { statusCode: status, error: "refused", code });
}

function attemptEnvelope(
  wire: ReturnsWire,
  attemptId: string,
  result: unknown,
): Response {
  if (result instanceof Response) return result;
  return jsonResponse(200, {
    attemptId,
    phaseId: wire.phaseId,
    expiresAtMs: Date.now() + 600_000,
    result,
  });
}

async function directoryAnswer(
  wire: ReturnsWire,
  directory: EnvironmentListResponseV11,
): Promise<Response> {
  await wire.directoryGate;
  return jsonResponse(200, directory);
}

async function preparedAnswer(
  wire: ReturnsWire,
  attemptId: string,
): Promise<Response> {
  await wire.prepareGate;
  return jsonResponse(200, {
    attemptId,
    expiresAtMs: wire.draftExpiresAtMs(),
  });
}

async function startedAnswer(
  wire: ReturnsWire,
  provider: string,
  attemptId: string,
): Promise<Response> {
  await wire.startGate;
  return attemptEnvelope(
    wire,
    attemptId,
    wire.start(provider) ?? {
      kind: "authorize",
      url: authorizeUrl(provider),
      launchNonce: WIRE_LAUNCH_NONCE,
    },
  );
}

function returnsRoute(
  wire: ReturnsWire,
  request: OwnEnvironmentTransportRequest,
): Response | Promise<Response> | undefined {
  const environment = `/api/v3/environments/${ENVIRONMENT_ID}`;
  const prefix = `${environment}/connector-returns/`;
  const path = request.url.pathname;
  if (path === `${environment}/members`)
    return jsonResponse(200, { viewer: { effectiveRole: wire.teamRole } });
  if (!path.startsWith(prefix)) return undefined;
  const body = bodyRecord(request.body);
  wire.calls.push({
    method: request.method,
    path,
    body,
    headers: request.headers,
  });
  const segments = path.slice(prefix.length).split("/");
  const subject = segments[0] ?? "";
  const operation = segments[1] ?? "";
  if (subject === "capabilities") {
    return jsonResponse(200, {
      version: 1,
      providers: wire.providers,
      fixedMcpCatalogueIds: [],
    });
  }
  if (operation === "prepare") return preparedAnswer(wire, attemptIdOf(body));
  if (operation === "start")
    return startedAnswer(wire, subject, attemptIdOf(body));
  if (operation === "status") {
    return attemptEnvelope(wire, subject, wire.status());
  }
  if (operation === "redeem") {
    return attemptEnvelope(wire, subject, wire.redeem());
  }
  if (operation === "choose") {
    return attemptEnvelope(wire, subject, wire.choose());
  }
  if (operation === "cancel") {
    return attemptEnvelope(wire, subject, wire.cancel());
  }
  return undefined;
}

export function wireCalls(wire: ReturnsWire, operation: string): ReturnCall[] {
  return wire.calls.filter((call) => call.path.endsWith(`/${operation}`));
}

/** The requests that reached the wire, as "METHOD operation" in order. */
export function returnSteps(wire: ReturnsWire): string[] {
  const marker = "connector-returns/";
  return wire.calls.map(
    (call) =>
      `${call.method} ${call.path.slice(call.path.indexOf(marker) + marker.length)}`,
  );
}

/** The first request of `operation` that reached the wire; the step must have run. */
export function firstCall(wire: ReturnsWire, operation: string): ReturnCall {
  const call = wireCalls(wire, operation).at(0);
  if (call === undefined) throw new Error(`the app sent no ${operation}`);
  return call;
}

export function startedAttemptId(wire: ReturnsWire): string {
  return attemptIdOf(firstCall(wire, "prepare").body);
}

export function slackServices(
  connected: boolean,
): EnvironmentConnectorsResponse {
  if (!connected) {
    return {
      connectors: [
        {
          catalogueId: CATALOGUE_ID,
          tools: null,
          events: { status: "disconnected", installs: [] },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        },
      ],
    };
  }
  return {
    connectors: [
      {
        catalogueId: CATALOGUE_ID,
        tools: null,
        events: {
          status: "connected",
          installs: [
            {
              id: SLACK_INSTALL_KEY,
              environmentId: ENVIRONMENT_ID,
              provider: "slack",
              vendorAccountId: null,
              vendorAccountLabel: null,
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ],
        },
        actionSnapshot: SLACK_CONNECTED.actionSnapshot,
      },
    ],
  };
}

export function renderedRow(catalogueId: string): EnvironmentConnectorSummary {
  const client = harness.queryClient;
  if (client === null) throw new Error("query client was not started");
  const query = mountedServicesQuery(client);
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(query.queryKey);
  const row = answer?.value.connectors.find(
    (connector) => connector.catalogueId === catalogueId,
  );
  if (row === undefined) throw new Error("expected the rendered connector row");
  return row;
}

export function renderedGithubRow(): GithubConnectorSummary {
  const row = renderedRow("github");
  if (!("github" in row)) throw new Error("expected a GitHub account row");
  return row;
}

/** Replaces the rendered list with `accounts`, as a read that finished earlier would have. */
function seedGithubServices(
  client: QueryClient,
  accounts: readonly GithubConnectorAccount[],
): void {
  const query = mountedServicesQuery(client);
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(query.queryKey);
  if (answer === undefined) throw new Error("missing services answer");
  act(() => {
    client.setQueryData(query.queryKey, {
      value: { connectors: [githubRow(accounts, false)] },
      sequence: answer.sequence + 1,
    });
  });
}

/** Everything the app keeps in memory for a connect: no vendor page, nonce or login may sit in it. */
export function heldState(client: QueryClient): string {
  return JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state.data]),
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables),
  ]);
}

export function expectNoVendorPage(card: MountedCard): void {
  const held = heldState(card.live.queryClient);
  expect(held).not.toContain(GITHUB_AUTHORIZE_URL);
  expect(held).not.toContain(WIRE_LAUNCH_NONCE);
  expect(JSON.stringify(card.runner.saved())).not.toContain(
    GITHUB_AUTHORIZE_URL,
  );
  expect(document.body.textContent).not.toContain(WIRE_LAUNCH_NONCE);
  expectNoUrlOrReason();
}

export interface MountedCard {
  readonly live: LiveRender;
  readonly runner: RecordingRunner;
  readonly botRefreshes: () => number;
}

interface CardInput {
  readonly wire: ReturnsWire;
  readonly catalogueId: string;
  readonly directory: EnvironmentListResponseV11;
}

/** Renders the card over the signed-in app's own Connect runtime and the served wire. */
export function mountCard(input: CardInput): Promise<MountedCard> {
  return mountCards({ ...input, peer: null });
}

/** The same, with a second service's card in the chat when `peer` names one. */
export async function mountCards(
  input: CardInput & { readonly peer: string | null },
): Promise<MountedCard> {
  await signInWithFamily();
  const recording = recordingRunner();
  harness.transport?.restore();
  harness.transport = installOwnEnvironmentTransport(
    (request) =>
      request.url.toString() === DIRECTORY_URL
        ? directoryAnswer(input.wire, input.directory)
        : (servicesAnswer(request) ?? returnsRoute(input.wire, request)),
    input.directory,
  );
  const live = renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect: undefined,
    dismiss: vi.fn(),
    catalogueId: input.catalogueId,
    ...(input.peer === null
      ? {}
      : { peerBlockId: "block-peer", peerCatalogueId: input.peer }),
    runner: recording.runner,
  });
  const invalidate = vi.spyOn(live.queryClient, "invalidateQueries");
  await act(async () => {
    await recording.ready;
  });
  return {
    live,
    runner: recording,
    botRefreshes: () =>
      invalidate.mock.calls.filter((call) => {
        const key = call[0]?.queryKey;
        return Array.isArray(key) && key[0] === "bot-connector-settings";
      }).length,
  };
}

/** The one card proposing `name`. */
export function proposalCard(name: string): HTMLElement {
  const card = screen
    .getByText(markedLine(`Connect ${name} to Personal`))
    .closest<HTMLElement>('[data-testid="connector-proposal"]');
  if (card === null) throw new Error(`no card proposes ${name}`);
  return card;
}

export async function pressOnCard(name: string, button: string): Promise<void> {
  const control = await waitFor(() => {
    const found = within(proposalCard(name)).getByRole("button", {
      name: button,
    });
    expect(found).toHaveProperty("disabled", false);
    return found;
  });
  fireEvent.click(control);
}

interface HeldServices {
  readonly asked: () => Promise<void>;
  readonly release: () => void;
}

/** Holds the next services read; its answer is what the route serves at release. */
export function holdNextServices(): HeldServices {
  const served = harness.servicesRoute;
  const gate = Promise.withResolvers<void>();
  let asked = false;
  harness.servicesRoute = async (environmentId, nth) => {
    harness.servicesRoute = served;
    asked = true;
    await gate.promise;
    const answer = await harness.servicesRoute(environmentId, nth);
    if (answer === undefined) throw new Error("no services are served");
    return answer;
  };
  return {
    asked: () => waitFor(() => expect(asked).toBe(true)),
    release: gate.resolve,
  };
}

/** Every press and every read it started has finished. */
export async function settled(card: MountedCard): Promise<void> {
  await waitFor(() => {
    expect(card.live.queryClient.isMutating()).toBe(0);
    expect(card.live.queryClient.isFetching()).toBe(0);
  });
}

export async function pressConnect(name: string): Promise<void> {
  expect(
    await screen.findByText(markedLine(`Connect ${name} to Personal`)),
  ).toBeTruthy();
  const button = await screen.findByRole("button", { name: "Connect" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}

/**
 * Presses Connect and waits for the launcher to open: "Waiting for" also shows
 * while the attempt is still starting, so only the dispatched launch proves the
 * prepare and start were answered.
 */
export async function pressUntilWaiting(
  card: MountedCard,
  name: string,
): Promise<void> {
  await pressConnect(name);
  await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
  expect(await screen.findByText(`Waiting for ${name}`)).toBeTruthy();
}

export function deliverReturn(card: MountedCard, wire: ReturnsWire): void {
  act(() => {
    card.runner.deliver({
      attemptId: startedAttemptId(wire),
      receipt: RECEIPT,
    });
  });
}

/** A GitHub press on the mounted runtime, driven to a delivered return that answers `result`. */
export async function githubReturn(input: {
  /** The accounts the list holds once the return was delivered. */
  readonly after: readonly GithubConnectorAccount[];
  readonly result: unknown;
  /** A list the cache holds before the return, as an earlier read left it. */
  readonly cached: readonly GithubConnectorAccount[] | null;
}): Promise<{
  readonly card: MountedCard;
  readonly wire: ReturnsWire;
  readonly trace: string[];
}> {
  let delivered = false;
  const trace: string[] = [];
  harness.servicesRoute = () => {
    trace.push("services");
    return githubServices(delivered ? input.after : []);
  };
  const wire = newReturnsWire(["github"]);
  wire.redeem = () => {
    trace.push("redeem");
    delivered = true;
    return input.result;
  };
  const card = await mountCard({
    wire,
    catalogueId: "github",
    directory: proposalDirectory,
  });
  await pressUntilWaiting(card, "GitHub");
  if (input.cached !== null)
    seedGithubServices(card.live.queryClient, input.cached);
  deliverReturn(card, wire);
  return { card, wire, trace };
}

/** A GitHub press whose return is the picker over two approved accounts. */
export async function githubPicker(allowAnother: boolean): Promise<{
  readonly card: MountedCard;
  readonly wire: ReturnsWire;
  readonly serve: (accounts: readonly GithubConnectorAccount[]) => void;
}> {
  let served: readonly GithubConnectorAccount[] = [];
  harness.servicesRoute = () => githubServices(served);
  const wire = newReturnsWire(["github"]);
  wire.redeem = () =>
    githubChooseResult([githubCandidate(1), githubCandidate(2)], allowAnother);
  const card = await mountCard({
    wire,
    catalogueId: "github",
    directory: proposalDirectory,
  });
  await pressUntilWaiting(card, "GitHub");
  wire.phaseId = PHASE_TWO;
  deliverReturn(card, wire);
  expect(await screen.findByText("Choose a GitHub account")).toBeTruthy();
  return {
    card,
    wire,
    serve: (accounts) => {
      served = accounts;
    },
  };
}

export const teamViewerDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Acme",
      effectiveRole: "viewer",
      kind: "team",
      hostCount: 1,
      providerHandle: "acme",
    },
  ],
};

function eventsRow(catalogueId: string): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}

export function rowOf(catalogueId: string): EnvironmentConnectorSummary {
  return catalogueId === "github"
    ? githubRow([], false)
    : eventsRow(catalogueId);
}

export function serveUnconnected(catalogueId: string): void {
  harness.servicesRoute = () =>
    jsonResponse(200, { connectors: [rowOf(catalogueId)] });
}

/** Holds the answers of `stage` until the returned release. */
export function holdStage(wire: ReturnsWire, stage: string): () => void {
  const gate = Promise.withResolvers<void>();
  if (stage === "prepare") wire.prepareGate = gate.promise;
  else wire.startGate = gate.promise;
  return gate.resolve;
}
