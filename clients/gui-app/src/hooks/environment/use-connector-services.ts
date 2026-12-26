import {
  queryOptions,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_REQUEST_REREAD_MS,
  githubRequestGoesOn,
  type EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useAppReturn } from "@/hooks/use-app-return";
import { signInReadMeta, subscribeSignInMoved } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const authInstances = new WeakMap<object, number>();
let nextAuthInstance = 0;
let authorizationEpoch = 0;
let stopAuthorizationWatch: (() => void) | null = null;
const authorizationListeners = new Set<() => void>();
const deniedAnswers = new WeakMap<Query, number | null>();
const deniedEnvironments = new WeakMap<object, Map<string, EnvironmentCloud>>();
/** The queries whose next read is a `reread`, until that read begins. */
const rereads = new WeakSet<Query>();
/** The queries whose latest read began as a `reread`. */
const quietReads = new WeakSet<Query>();
const quietReadListeners = new Set<() => void>();
let nextAnswer = 0;

interface ConnectorServicesAnswer {
  readonly value: EnvironmentConnectorsResponse;
  readonly sequence: number;
}

export interface ConnectorServicesAuth {
  currentAuthEra: () => {
    readonly identity: string | null;
    readonly credentialGeneration: number;
  };
}

interface ConnectorServicesEra {
  readonly authorized: boolean;
  readonly cloud: EnvironmentCloud;
  readonly auth: ConnectorServicesAuth | null;
  readonly viewerId: string;
  readonly generation: number;
  readonly authzEpoch: number;
}

interface ConnectorServicesDenial {
  readonly error: unknown;
  readonly signal: AbortSignal;
  readonly current: boolean;
  readonly issuingQuery: Query | undefined;
  readonly sameQuery: boolean;
  readonly cachedSequence: number | null;
  readonly auth: object | null;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly cloud: EnvironmentCloud;
}

function connectorServicesAnswer(
  value: EnvironmentConnectorsResponse,
  kept: ConnectorServicesAnswer | null,
): ConnectorServicesAnswer {
  if (kept !== null && replaceEqualDeep(kept.value, value) === kept.value)
    return kept;
  nextAnswer += 1;
  return { value, sequence: nextAnswer };
}

/**
 * The answer a `reread` leaves in place while the rows are as they were, so a
 * press made on them goes on unchanged. Null for a read that was asked for, and
 * after a refusal or a failure: the read is then always a new answer.
 */
function takeAnswerToKeep(
  query: Query | undefined,
  cached: ConnectorServicesAnswer | undefined,
): ConnectorServicesAnswer | null {
  if (query === undefined) return null;
  const quiet = rereads.delete(query);
  if (quiet) quietReads.add(query);
  else quietReads.delete(query);
  for (const notify of quietReadListeners) notify();
  return quiet &&
    cached !== undefined &&
    query.state.status === "success" &&
    deniedAnswers.get(query) !== cached.sequence
    ? cached
    : null;
}

function subscribeQuietReads(listener: () => void): () => void {
  quietReadListeners.add(listener);
  return () => void quietReadListeners.delete(listener);
}

/** Whether a read is on its way that somebody waits for. */
function useReadProgress(
  query: Query | undefined,
  fetching: boolean,
  answer: ConnectorServicesAnswer | undefined,
) {
  const isQuiet = useSyncExternalStore(
    subscribeQuietReads,
    () => query !== undefined && quietReads.has(query),
    () => false,
  );
  const isFetching = fetching && !isQuiet;
  return { isFetching, isAwaited: isFetching && !isUnasked(query, answer) };
}

/** Whether a press on a connector is still at work. It reads again itself. */
export function connectorPressRuns(client: QueryClient): boolean {
  return [
    environmentMutationKeys.connectorServiceWrite(),
    environmentMutationKeys.connectorReturn(),
    environmentMutationKeys.githubUnlink(),
    environmentMutationKeys.configurationMcpServersPut(),
    environmentMutationKeys.configurationMcpServersDelete(),
    environmentMutationKeys.configurationMcpServersSetEnabled(),
  ].some((mutationKey) => client.isMutating({ mutationKey }) > 0);
}

function isAccessRefusal(error: unknown): boolean {
  return (
    error instanceof EnvironmentCloudError &&
    (error.kind === "unauthorized" ||
      error.kind === "forbidden" ||
      error.kind === "not_readable")
  );
}

/** Whether a GitHub request in the answer still waits for the account's owner. */
function requestGoesOn(answer: ConnectorServicesAnswer | undefined): boolean {
  return (
    answer?.value.connectors.some(
      (service) =>
        "github" in service &&
        service.github.accounts.some(githubRequestGoesOn),
    ) === true
  );
}

/** The read of each list that news from elsewhere started last. */
const newsReads = new WeakMap<Query, Promise<unknown>>();

/** Whether a read of this query is one that nobody asked for. */
function isUnasked(
  query: Query | undefined,
  answer: ConnectorServicesAnswer | undefined,
): boolean {
  return (
    query?.state.status === "success" &&
    !query.state.isInvalidated &&
    (requestGoesOn(answer) ||
      (newsReads.has(query) && newsReads.get(query) === query.promise))
  );
}

/** A quiet reread keeps its answer immediately, a GitHub refresh after one retry. */
function keepsAnswer(
  query: Query | undefined,
  answer: ConnectorServicesAnswer,
  kept: ConnectorServicesAnswer | null,
  error: unknown,
): boolean {
  if (isAccessRefusal(error)) return false;
  return (
    kept !== null ||
    (isUnasked(query, answer) && query?.state.fetchFailureCount === 1)
  );
}

/** One shared listener while these reads are mounted; an idle gap retires old cache keys. */
function subscribeAuthorizationEpoch(listener: () => void): () => void {
  authorizationListeners.add(listener);
  if (stopAuthorizationWatch === null) {
    stopAuthorizationWatch = useAuthStore.subscribe((state, previous) => {
      if (
        authorizesCloudCapability(state.status) ===
        authorizesCloudCapability(previous.status)
      )
        return;
      authorizationEpoch += 1;
      for (const notify of authorizationListeners) notify();
    });
  }
  return () => {
    authorizationListeners.delete(listener);
    if (authorizationListeners.size !== 0) return;
    stopAuthorizationWatch?.();
    stopAuthorizationWatch = null;
    authorizationEpoch += 1;
  };
}

function authInstanceKey(auth: object | null): number {
  if (auth === null) return 0;
  const existing = authInstances.get(auth);
  if (existing !== undefined) return existing;
  nextAuthInstance += 1;
  authInstances.set(auth, nextAuthInstance);
  return nextAuthInstance;
}

function denialKey(environmentId: string, viewerId: string): string {
  return JSON.stringify([environmentId, viewerId]);
}

function environmentDenied(
  auth: object | null,
  environmentId: string | null,
  viewerId: string,
): boolean {
  if (auth === null || environmentId === null) return false;
  const origin = deniedEnvironments
    .get(auth)
    ?.get(denialKey(environmentId, viewerId));
  return origin?.onOriginSignIn() === true;
}

/** Live sign-in for this environment, including a remembered refusal. */
export function connectorServicesViewAllowed(input: {
  readonly auth: ConnectorServicesAuth | null;
  readonly environmentId: string | null;
  readonly viewerId: string;
}): boolean {
  if (input.auth === null || input.environmentId === null) return false;
  const current = useAuthStore.getState();
  return (
    input.auth.currentAuthEra().identity === input.viewerId &&
    current.contextMetadata?.userId === input.viewerId &&
    authorizesCloudCapability(current.status) &&
    !environmentDenied(input.auth, input.environmentId, input.viewerId)
  );
}

function connectorServicesEraCurrent(era: ConnectorServicesEra): boolean {
  const current = useAuthStore.getState();
  const authEra = era.auth?.currentAuthEra();
  return (
    era.authorized &&
    era.cloud.onOriginSignIn() &&
    authEra !== undefined &&
    authEra.identity === era.viewerId &&
    authEra.credentialGeneration === era.generation &&
    authorizationEpoch === era.authzEpoch &&
    current.contextMetadata?.userId === era.viewerId &&
    authorizesCloudCapability(current.status)
  );
}

function rememberConnectorServicesDenial(
  denial: ConnectorServicesDenial,
): void {
  if (
    !isAccessRefusal(denial.error) ||
    denial.signal.aborted ||
    !denial.current ||
    denial.issuingQuery === undefined ||
    !denial.sameQuery
  ) {
    return;
  }
  deniedAnswers.set(denial.issuingQuery, denial.cachedSequence);
  if (denial.auth === null) return;
  rememberEnvironmentDenial(
    denial.auth,
    denial.environmentId,
    denial.viewerId,
    denial.cloud,
  );
}

function rememberEnvironmentDenial(
  auth: object,
  environmentId: string,
  viewerId: string,
  cloud: EnvironmentCloud,
): void {
  const denied =
    deniedEnvironments.get(auth) ?? new Map<string, EnvironmentCloud>();
  denied.set(denialKey(environmentId, viewerId), cloud);
  deniedEnvironments.set(auth, denied);
}

function forgetConnectorServicesDenial(
  auth: object,
  environmentId: string,
  viewerId: string,
): void {
  deniedEnvironments.get(auth)?.delete(denialKey(environmentId, viewerId));
}

type ServicesListener = (
  client: QueryClient,
  environmentId: string,
  viewerId: string,
  services: EnvironmentConnectorsResponse,
) => void;

const listeners = new Set<ServicesListener>();

/** Only successful network reads in the current sign-in, never cached answers. */
export function onConnectorServicesRead(
  listener: ServicesListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const connectorServicesPrefix = ["environment", "connector-services"] as const;

export function connectorServicesEnvironmentKey(environmentId: string) {
  return [...connectorServicesPrefix, environmentId] as const;
}

/** Direct writes invalidate this viewer's reads across sign-in generations. */
export function connectorServicesScopeKey(
  environmentId: string,
  viewerId: string,
) {
  return [...connectorServicesEnvironmentKey(environmentId), viewerId] as const;
}

// Several attempts can finish their status checks a few milliseconds
// apart. Share one list read per fastest status interval.
export const CONNECTOR_POLL_MS = 3_000;
const lastPoll = new WeakMap<Query, number>();

export function pollConnectorServices(
  client: QueryClient,
  environmentId: string,
  viewerId: string,
  providerKey: readonly unknown[] | null,
): void {
  if (document.visibilityState !== "visible") return;
  const queryKey = connectorServicesScopeKey(environmentId, viewerId);
  const now = Date.now();
  const provider =
    providerKey &&
    client.getQueryCache().find({ queryKey: providerKey, exact: true });
  const idle: QueryFilters = {
    queryKey,
    type: "active",
    fetchStatus: "idle",
    predicate(query) {
      // The list key appends the numeric auth instance. Subqueries append
      // their names, and only Teams needs a separate connection query.
      if (
        typeof query.queryKey[queryKey.length] !== "number" &&
        query !== provider
      )
        return false;
      const last = lastPoll.get(query);
      return last === undefined || now - last >= CONNECTOR_POLL_MS;
    },
  };
  const reads = client.getQueryCache().findAll(idle);
  for (const query of reads) {
    if (query !== provider) rereads.add(query);
    lastPoll.set(query, now);
    void client.refetchQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  }
}

/**
 * Reads the list again because of news from elsewhere, and settles once the
 * views on screen have their answer. A failure takes nothing off them.
 */
export async function rereadConnectorServicesOnNews(
  client: QueryClient,
  environmentId: string,
  viewerId: string,
): Promise<void> {
  const queryKey = connectorServicesScopeKey(environmentId, viewerId);
  void client.invalidateQueries({
    queryKey,
    type: "inactive",
    refetchType: "none",
  });
  const onScreen: QueryFilters = { queryKey, type: "active" };
  const read = client.refetchQueries(onScreen);
  for (const query of client.getQueryCache().findAll(onScreen))
    if (query.promise !== undefined) newsReads.set(query, query.promise);
  await read;
}

export function connectorServicesViewerFilter(viewerId: string): QueryFilters {
  return {
    queryKey: connectorServicesPrefix,
    predicate: (query) => query.queryKey[3] === viewerId,
  };
}

interface ConnectorServicesClickScope {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly auth: ConnectorServicesAuth;
  readonly cloud: EnvironmentCloud;
}

function connectorServicesClickScope(input: {
  readonly environmentId: string | null;
  readonly viewerId: string;
  readonly auth: ConnectorServicesAuth | null;
  readonly cloud: EnvironmentCloud | null;
  readonly authorized: boolean;
}): ConnectorServicesClickScope | null {
  if (
    input.environmentId === null ||
    input.viewerId.length === 0 ||
    input.auth === null ||
    input.cloud === null ||
    !input.authorized
  ) {
    return null;
  }
  const environmentId = input.environmentId;
  const auth = input.auth;
  if (
    !connectorServicesViewAllowed({
      auth,
      environmentId,
      viewerId: input.viewerId,
    })
  ) {
    return null;
  }
  return {
    environmentId,
    viewerId: input.viewerId,
    auth,
    cloud: input.cloud,
  };
}

/** The sign-in a click checked. `current` is that same scope after an await. */
export interface ConnectorServicesContinuation {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly current: () => boolean;
}

export function captureConnectorServicesContinuation(input: {
  readonly environmentId: string | null;
  readonly viewerId: string;
  readonly auth: ConnectorServicesAuth | null;
  readonly cloud: EnvironmentCloud | null;
  readonly authorized: boolean;
}): ConnectorServicesContinuation | null {
  const scope = connectorServicesClickScope(input);
  if (scope === null) return null;
  const era: ConnectorServicesEra = {
    authorized: true,
    cloud: scope.cloud,
    auth: scope.auth,
    viewerId: scope.viewerId,
    generation: scope.auth.currentAuthEra().credentialGeneration,
    authzEpoch: authorizationEpoch,
  };
  if (!connectorServicesEraCurrent(era)) return null;
  return {
    environmentId: scope.environmentId,
    viewerId: scope.viewerId,
    current: () =>
      connectorServicesEraCurrent(era) &&
      !environmentDenied(scope.auth, scope.environmentId, scope.viewerId),
  };
}

/** The sign-in and cache entry a successful list was rendered from. */
export interface ConnectorServicesAnswerScope {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly authInstance: number;
  readonly generation: number;
  readonly authzEpoch: number;
  readonly authorized: boolean;
  readonly sequence: number;
}

/**
 * The rendered combined read a fenced write is sent against: the cache row it
 * came from and the sign-in that read it. Every write fenced to it rolls back
 * through `retireUnreplacedConnectorRead`.
 */
export interface ConnectorServicesFencedRead {
  readonly client: QueryClient;
  readonly auth: ConnectorServicesAuth;
  /** The origin the answer was read on, and the only one it is spent for. */
  readonly cloud: EnvironmentCloud;
  readonly answer: ConnectorServicesAnswerScope;
  readonly query: Query;
}

/** The rendered list a press checked, including its cache row. */
export interface ConnectorServicesRenderedContinuation
  extends ConnectorServicesContinuation, ConnectorServicesFencedRead {
  readonly accessCurrent: () => boolean;
}

function renderedAnswerMatchesLive(
  answer: ConnectorServicesAnswerScope,
  auth: ConnectorServicesAuth,
  authorized: boolean,
): boolean {
  const era = auth.currentAuthEra();
  return (
    authorized &&
    answer.authorized &&
    answer.viewerId.length > 0 &&
    era.identity === answer.viewerId &&
    era.credentialGeneration === answer.generation &&
    answer.authzEpoch === authorizationEpoch &&
    answer.authInstance === authInstanceKey(auth)
  );
}

function servicesQuery(
  client: QueryClient,
  answer: ConnectorServicesAnswerScope,
): Query | undefined {
  return client.getQueryCache().find({
    queryKey: connectorServicesKey(answer),
    exact: true,
  });
}

function renderedAnswerCached(
  client: QueryClient,
  answer: ConnectorServicesAnswerScope,
): boolean {
  const query = servicesQuery(client, answer);
  if (query === undefined || query.state.status !== "success") return false;
  const data = client.getQueryData<ConnectorServicesAnswer>(
    connectorServicesKey(answer),
  );
  if (data === undefined || data.sequence !== answer.sequence) return false;
  const retired = deniedAnswers.get(query);
  return retired === undefined || data.sequence !== retired;
}

function renderedAnswerRetained(
  client: QueryClient,
  answer: ConnectorServicesAnswerScope,
  query: Query,
): boolean {
  const current = servicesQuery(client, answer);
  if (current !== query) return false;
  const data = client.getQueryData<ConnectorServicesAnswer>(
    connectorServicesKey(answer),
  );
  return data !== undefined && data.sequence === answer.sequence;
}

/** Told apart from the server's own `not_readable` answer. */
export class RetiredConnectorServicesRead extends EnvironmentCloudError {
  constructor() {
    super("not_readable", "Could not read connectors.");
  }
}

function publishConnectorServicesRefusal(query: Query): void {
  const refused = new RetiredConnectorServicesRead();
  query.setState({
    ...query.state,
    data: undefined,
    error: refused,
    fetchFailureReason: refused,
    fetchStatus: "idle",
    status: "error",
  });
}

function buildRenderedConnectorServices(
  input: {
    readonly answer: ConnectorServicesAnswerScope | null;
    readonly auth: ConnectorServicesAuth | null;
    readonly cloud: EnvironmentCloud | null;
    readonly authorized: boolean;
    readonly client: QueryClient;
  },
  requireCached: boolean,
): ConnectorServicesRenderedContinuation | null {
  const answer = input.answer;
  const auth = input.auth;
  const cloud = input.cloud;
  if (answer === null || auth === null || cloud === null) return null;
  if (!renderedAnswerMatchesLive(answer, auth, input.authorized)) return null;
  if (requireCached && !renderedAnswerCached(input.client, answer)) return null;
  const query = servicesQuery(input.client, answer);
  if (query === undefined || isAccessRefusal(query.state.error)) return null;
  const era: ConnectorServicesEra = {
    authorized: true,
    cloud,
    auth,
    viewerId: answer.viewerId,
    generation: answer.generation,
    authzEpoch: answer.authzEpoch,
  };
  const accessCurrent = () =>
    connectorServicesEraCurrent(era) &&
    renderedAnswerMatchesLive(answer, auth, input.authorized) &&
    !environmentDenied(auth, answer.environmentId, answer.viewerId) &&
    !isAccessRefusal(query.state.error);
  if (!accessCurrent()) return null;
  return {
    environmentId: answer.environmentId,
    viewerId: answer.viewerId,
    client: input.client,
    auth,
    cloud,
    answer,
    query,
    accessCurrent,
    current: () =>
      accessCurrent() && renderedAnswerCached(input.client, answer),
  };
}

/**
 * Binds a click to the answer on screen. A newer sign-in sampled at press
 * time is not that answer, so the click does not continue.
 */
export function captureRenderedConnectorServices(input: {
  readonly answer: ConnectorServicesAnswerScope | null;
  readonly auth: ConnectorServicesAuth | null;
  readonly cloud: EnvironmentCloud | null;
  readonly authorized: boolean;
  readonly client: QueryClient;
}): ConnectorServicesRenderedContinuation | null {
  return buildRenderedConnectorServices(input, true);
}

function matchedActionRefusal(input: {
  readonly auth: ConnectorServicesAuth;
  readonly cloud: EnvironmentCloud;
  readonly answer: ConnectorServicesAnswerScope;
  readonly client: QueryClient;
  readonly query: Query;
}): boolean {
  const era: ConnectorServicesEra = {
    authorized: true,
    cloud: input.cloud,
    auth: input.auth,
    viewerId: input.answer.viewerId,
    generation: input.answer.generation,
    authzEpoch: input.answer.authzEpoch,
  };
  return (
    connectorServicesEraCurrent(era) &&
    renderedAnswerMatchesLive(input.answer, input.auth, true) &&
    renderedAnswerRetained(input.client, input.answer, input.query)
  );
}

/**
 * Publishes not_readable on the matching row after its read stops.
 * A newer sequence stays. The same sign-in keeps the refusal across a
 * bearer change until a later read succeeds.
 */
export async function retireConnectorServicesRead(input: {
  readonly client: QueryClient;
  readonly auth: ConnectorServicesAuth | null;
  readonly cloud: EnvironmentCloud | null;
  readonly answer: ConnectorServicesAnswerScope;
  readonly query: Query;
}): Promise<void> {
  const auth = input.auth;
  const cloud = input.cloud;
  if (auth === null || cloud === null) return;
  const matched = {
    auth,
    cloud,
    answer: input.answer,
    client: input.client,
    query: input.query,
  };
  if (!matchedActionRefusal(matched)) return;
  // revert would put the pre-fetch success back after this refusal.
  await input.query.cancel({ revert: false });
  if (!matchedActionRefusal(matched)) return;
  deniedAnswers.set(input.query, input.answer.sequence);
  rememberEnvironmentDenial(
    auth,
    input.answer.environmentId,
    input.answer.viewerId,
    cloud,
  );
  publishConnectorServicesRefusal(input.query);
}

/**
 * The one rollback every fenced write shares. A refused write spends the
 * snapshot it carried, and a reload that did not replace the rendered answer
 * leaves that spent snapshot readable with a success status, so a press made
 * after it would send the refused stamp again. Retiring the answer the write
 * was read from puts the row back on a read instead.
 *
 * A refresh that did replace the answer leaves it alone: the row then holds a
 * usable combined read, which is what a retry needs.
 */
export async function retireUnreplacedConnectorRead(
  read: ConnectorServicesFencedRead,
): Promise<void> {
  if (!renderedAnswerRetained(read.client, read.answer, read.query)) return;
  await retireConnectorServicesRead(read);
}

/** A direct authn read; this key is not a host RPC. */
function connectorServicesKey(identity: {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly authInstance: number;
  readonly generation: number;
  readonly authzEpoch: number;
  readonly authorized: boolean;
}) {
  return [
    ...connectorServicesScopeKey(identity.environmentId, identity.viewerId),
    identity.authInstance,
    identity.generation,
    identity.authzEpoch,
    identity.authorized,
  ] as const;
}

function renderedServicesAnswer(input: {
  readonly environmentId: string | null;
  readonly stored: ConnectorServicesAnswer | undefined;
  readonly viewerId: string;
  readonly authInstance: number;
  readonly generation: number;
  readonly authzEpoch: number;
  readonly authorized: boolean;
}): ConnectorServicesAnswerScope | null {
  if (input.environmentId === null || input.stored === undefined) return null;
  return {
    environmentId: input.environmentId,
    viewerId: input.viewerId,
    authInstance: input.authInstance,
    generation: input.generation,
    authzEpoch: input.authzEpoch,
    authorized: input.authorized,
    sequence: input.stored.sequence,
  };
}

/**
 * The combined read the rows on screen were rendered from, captured in that
 * render. Every stamp a guarded press carries is built from those rows, so the
 * press and its rollback hold the answer the stamp came from. Reading the
 * cache when the press runs instead would hand a late answer to the rollback:
 * a refusal for the answer on screen would then retire whichever answer
 * arrived while the write was in flight.
 */
export function useRenderedConnectorServicesRead(
  answer: ConnectorServicesAnswerScope | null,
): ConnectorServicesRenderedContinuation | null {
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return buildRenderedConnectorServices(
    {
      answer,
      auth,
      cloud: source?.() ?? null,
      authorized,
      client,
    },
    false,
  );
}

/** A response may only enter the cache for the sign-in and environment that sent it. */
export interface ConnectorServicesResult {
  readonly viewKey: string;
  readonly answer: ConnectorServicesAnswerScope | null;
  readonly data: EnvironmentConnectorsResponse | undefined;
  /** When `data` was read. */
  readonly readAt: number;
  readonly error: Error | null;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isSuccess: boolean;
  /** False during a `reread`, which nobody waits for. */
  readonly isFetching: boolean;
  /**
   * False while the read under way is one that nobody asked for, made because of
   * a GitHub request: what is shown stays good until it answers.
   */
  readonly isAwaited: boolean;
  /** False while the answer is one another view had read before this one. */
  readonly isFetchedAfterMount: boolean;
  readonly accessRefused: boolean;
  readonly isViewAllowed: () => boolean;
  readonly fetchStatus: "fetching" | "paused" | "idle";
  readonly refetch: () => Promise<void>;
  /**
   * Reads again though nobody asked: not beside another read or while a press
   * is at work. A failure other than a refusal changes nothing. Answers
   * whether the rows have changed.
   */
  readonly reread: () => Promise<boolean>;
}

export function useConnectorServices(
  environmentId: string | null,
): ConnectorServicesResult {
  const source = useEnvironmentCloud();
  const queryClient = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const subscribe = useCallback(
    (listener: () => void) =>
      auth === null ? () => undefined : subscribeSignInMoved(auth, listener),
    [auth],
  );
  const generation = useSyncExternalStore(
    subscribe,
    () => auth?.currentAuthEra().credentialGeneration ?? -1,
    () => -1,
  );
  const authzEpoch = useSyncExternalStore(
    subscribeAuthorizationEpoch,
    () => authorizationEpoch,
    () => authorizationEpoch,
  );
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const isViewAllowed = useCallback(
    (): boolean =>
      connectorServicesViewAllowed({ auth, environmentId, viewerId }),
    [auth, environmentId, viewerId],
  );
  const instance = authInstanceKey(auth);
  const queryKey = connectorServicesKey({
    environmentId: environmentId ?? "",
    viewerId,
    authInstance: instance,
    generation,
    authzEpoch,
    authorized,
  });
  const result = useQuery(
    // The source captures the sign-in represented by viewerId; its function
    // identity is not a cache key, and its origin is checked before and after.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<ConnectorServicesAnswer>({
      queryKey,
      meta: signInReadMeta(viewerId, null),
      retry: (failureCount, error) =>
        !isAccessRefusal(error) && failureCount < 1,
      refetchInterval: ({ state }) =>
        requestGoesOn(state.data) && !isAccessRefusal(state.error)
          ? GITHUB_REQUEST_REREAD_MS
          : false,
      refetchOnWindowFocus: ({ state }) =>
        requestGoesOn(state.data) && !isAccessRefusal(state.error)
          ? "always"
          : false,
      enabled:
        environmentId !== null &&
        source !== null &&
        viewerId.length > 0 &&
        authorized,
      queryFn: async ({ signal }) => {
        if (source === null || environmentId === null) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        const cloud = source();
        const era: ConnectorServicesEra = {
          authorized,
          cloud,
          auth,
          viewerId,
          generation,
          authzEpoch,
        };
        if (!connectorServicesEraCurrent(era)) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        const cached =
          queryClient.getQueryData<ConnectorServicesAnswer>(queryKey);
        const issuingQuery = queryClient
          .getQueryCache()
          .find({ queryKey, exact: true });
        const sameIssuingQuery = (): boolean =>
          issuingQuery !== undefined &&
          queryClient.getQueryCache().find({ queryKey, exact: true }) ===
            issuingQuery;
        const kept = takeAnswerToKeep(issuingQuery, cached);
        const watching = [...listeners];
        let value: EnvironmentConnectorsResponse;
        try {
          value = await listConfigurationConnectors(cloud, environmentId);
        } catch (error) {
          rememberConnectorServicesDenial({
            error,
            signal,
            current: connectorServicesEraCurrent(era),
            issuingQuery,
            sameQuery: sameIssuingQuery(),
            cachedSequence: cached?.sequence ?? null,
            auth,
            environmentId,
            viewerId,
            cloud,
          });
          if (
            cached !== undefined &&
            keepsAnswer(issuingQuery, cached, kept, error) &&
            connectorServicesEraCurrent(era)
          )
            return cached;
          throw error;
        }
        if (!connectorServicesEraCurrent(era)) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        if (!signal.aborted && sameIssuingQuery() && auth !== null) {
          forgetConnectorServicesDenial(auth, environmentId, viewerId);
          for (const listener of watching)
            if (listeners.has(listener))
              listener(queryClient, environmentId, viewerId, value);
        }
        return connectorServicesAnswer(value, kept);
      },
    }),
  );
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  const deniedSequence =
    query === undefined ? undefined : deniedAnswers.get(query);
  const accessRefused =
    environmentDenied(auth, environmentId, viewerId) ||
    isAccessRefusal(result.error) ||
    (query !== undefined &&
      deniedAnswers.has(query) &&
      (result.data === undefined || result.data.sequence === deniedSequence));
  const stored = !authorized || accessRefused ? undefined : result.data;
  const data = stored?.value;
  const answer = renderedServicesAnswer({
    environmentId,
    stored,
    viewerId,
    authInstance: instance,
    generation,
    authzEpoch,
    authorized,
  });
  const refetchQuery = result.refetch;
  // A window beside the browser regains focus without having been hidden.
  useAppReturn(
    requestGoesOn(stored),
    useCallback(async () => {
      await refetchQuery({ cancelRefetch: false });
    }, [refetchQuery]),
  );
  const refetch = useCallback(async () => {
    await refetchQuery();
  }, [refetchQuery]);
  const progress = useReadProgress(query, result.isFetching, result.data);
  const { isEnabled } = result;
  const reread = async (): Promise<boolean> => {
    if (
      !isEnabled ||
      query?.state.fetchStatus !== "idle" ||
      connectorPressRuns(queryClient)
    )
      return false;
    const before = query.state.data;
    rereads.add(query);
    await refetchQuery();
    rereads.delete(query);
    return query.state.data !== before;
  };
  return {
    viewKey: JSON.stringify([
      environmentId,
      viewerId,
      instance,
      authzEpoch,
      authorized,
    ]),
    answer,
    data,
    readAt: result.dataUpdatedAt,
    error: result.error,
    isPending: result.isPending,
    isError: result.isError,
    isSuccess: result.isSuccess,
    ...progress,
    isFetchedAfterMount: result.isFetchedAfterMount,
    accessRefused,
    isViewAllowed,
    fetchStatus: result.fetchStatus,
    refetch,
    reread,
  };
}
