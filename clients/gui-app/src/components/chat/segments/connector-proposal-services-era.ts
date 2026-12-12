import type { Query, QueryClient } from "@tanstack/react-query";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { SignInEras } from "@/lib/auth/sign-in-moves";
import { connectorProposalQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** A connector list and the read that produced it. A later read has a new sequence. */
export interface ProposalServicesAnswer {
  readonly value: EnvironmentConnectorsResponse;
  readonly sequence: number;
}

interface ProposalServicesEra {
  readonly authorized: boolean;
  readonly cloud: EnvironmentCloud;
  readonly auth: SignInEras | null;
  readonly viewerId: string;
  readonly generation: number;
  readonly authzEpoch: number;
}

interface ProposalServicesDenial {
  readonly error: unknown;
  readonly signal: AbortSignal;
  readonly current: boolean;
  readonly issuingQuery: Query | undefined;
  readonly sameQuery: boolean;
  readonly cachedSequence: number | null;
  readonly auth: SignInEras | null;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly cloud: EnvironmentCloud;
}

export interface ProposalServicesLoad {
  readonly environmentId: string | null;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly reader: (
    cloud: EnvironmentCloud,
    environmentId: string,
  ) => Promise<EnvironmentConnectorsResponse>;
  readonly authorized: boolean;
  readonly viewerId: string;
  readonly generation: number;
  readonly authzEpoch: number;
  readonly instance: number;
  readonly auth: SignInEras | null;
  readonly client: QueryClient;
  readonly signal: AbortSignal;
}

const PROPOSAL_SERVICES_AUTH = "proposalServicesAuth";

const authInstances = new WeakMap<object, number>();
const deniedAnswers = new WeakMap<Query, number | null>();
const deniedEnvironments = new WeakMap<object, Map<string, EnvironmentCloud>>();
let nextAuthInstance = 0;
let nextAnswer = 0;
let authorizationEpoch = 0;
let stopAuthorizationWatch: (() => void) | null = null;
const authorizationListeners = new Set<() => void>();

function noConnectorResponse(): EnvironmentCloudError {
  return new EnvironmentCloudError("no_response", "Could not read connectors.");
}

export function proposalAuthorizationEpoch(): number {
  return authorizationEpoch;
}

/** One shared listener while these reads are mounted; an idle gap retires old cache keys. */
export function subscribeProposalAuthorizationEpoch(
  listener: () => void,
): () => void {
  authorizationListeners.add(listener);
  if (stopAuthorizationWatch === null) {
    stopAuthorizationWatch = useAuthStore.subscribe((state, previous) => {
      if (
        authorizesCloudCapability(state.status) ===
        authorizesCloudCapability(previous.status)
      ) {
        return;
      }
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

export function proposalAuthInstanceKey(auth: object | null): number {
  if (auth === null) return 0;
  const existing = authInstances.get(auth);
  if (existing !== undefined) return existing;
  nextAuthInstance += 1;
  authInstances.set(auth, nextAuthInstance);
  return nextAuthInstance;
}

function isSignInEras(value: object): value is SignInEras {
  if (!("currentAuthEra" in value)) return false;
  if (!("getRequestContextProvider" in value)) return false;
  return (
    typeof value.currentAuthEra === "function" &&
    typeof value.getRequestContextProvider === "function"
  );
}

/** The sign-in carried on this query, dropped with the query. */
export function proposalAuthFromMeta(meta: unknown): SignInEras | null {
  if (typeof meta !== "object" || meta === null) return null;
  if (!(PROPOSAL_SERVICES_AUTH in meta)) return null;
  const value = meta[PROPOSAL_SERVICES_AUTH];
  if (typeof value !== "object" || value === null) return null;
  return isSignInEras(value) ? value : null;
}

export function proposalServicesMeta(
  viewerMeta: Record<string, unknown>,
  auth: SignInEras | null,
): Record<string, unknown> {
  return { ...viewerMeta, [PROPOSAL_SERVICES_AUTH]: auth };
}

export function proposalServicesQueryKey(input: {
  readonly environmentId: string | null;
  readonly viewerId: string;
  readonly instance: number;
  readonly generation: number;
  readonly authzEpoch: number;
  readonly authorized: boolean;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly reader: ProposalServicesLoad["reader"];
}): readonly unknown[] {
  return [
    ...connectorProposalQueryKeys.services({
      environmentId: input.environmentId ?? "",
      viewerId: input.viewerId,
    }),
    input.instance,
    input.generation,
    input.authzEpoch,
    input.authorized,
    input.cloudSource,
    input.reader,
  ];
}

export function isProposalAccessRefusal(error: unknown): boolean {
  return (
    error instanceof EnvironmentCloudError &&
    (error.kind === "unauthorized" ||
      error.kind === "forbidden" ||
      error.kind === "not_readable")
  );
}

export function retryProposalServicesRead(
  failureCount: number,
  error: unknown,
): boolean {
  return !isProposalAccessRefusal(error) && failureCount < 1;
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

/** Live sign-in and refusal for this environment. A rendered flag is not this. */
export function proposalServicesViewAllowed(input: {
  readonly auth: SignInEras | null;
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

function proposalServicesEraCurrent(era: ProposalServicesEra): boolean {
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

function rememberProposalServicesDenial(denial: ProposalServicesDenial): void {
  if (
    !isProposalAccessRefusal(denial.error) ||
    denial.signal.aborted ||
    !denial.current ||
    denial.issuingQuery === undefined ||
    !denial.sameQuery
  ) {
    return;
  }
  deniedAnswers.set(denial.issuingQuery, denial.cachedSequence);
  if (denial.auth === null) return;
  const denied =
    deniedEnvironments.get(denial.auth) ?? new Map<string, EnvironmentCloud>();
  denied.set(denialKey(denial.environmentId, denial.viewerId), denial.cloud);
  deniedEnvironments.set(denial.auth, denied);
}

function forgetProposalServicesDenial(
  auth: object,
  environmentId: string,
  viewerId: string,
): void {
  deniedEnvironments.get(auth)?.delete(denialKey(environmentId, viewerId));
}

function proposalServicesAnswer(
  value: EnvironmentConnectorsResponse,
): ProposalServicesAnswer {
  nextAnswer += 1;
  return { value, sequence: nextAnswer };
}

function sameQueryAs(
  client: QueryClient,
  queryKey: readonly unknown[],
  issuing: Query | undefined,
): boolean {
  return (
    issuing !== undefined &&
    client.getQueryCache().find({ queryKey, exact: true }) === issuing
  );
}

/** A list enters the cache only for the sign-in era that asked for it. */
export async function loadProposalServices(
  input: ProposalServicesLoad,
): Promise<ProposalServicesAnswer> {
  const started = startProposalServicesLoad(input);
  const client = input.client;
  const queryKey = proposalServicesQueryKey(input);
  const issuing = client.getQueryCache().find({ queryKey, exact: true });
  const cached = client.getQueryData<ProposalServicesAnswer>(queryKey);
  try {
    const value = await input.reader(started.cloud, started.environmentId);
    if (!proposalServicesEraCurrent(started.era)) throw noConnectorResponse();
    if (
      !input.signal.aborted &&
      sameQueryAs(client, queryKey, issuing) &&
      started.era.auth !== null
    ) {
      forgetProposalServicesDenial(
        started.era.auth,
        started.environmentId,
        input.viewerId,
      );
    }
    return proposalServicesAnswer(value);
  } catch (error) {
    rememberProposalServicesDenial({
      error,
      signal: input.signal,
      current: proposalServicesEraCurrent(started.era),
      issuingQuery: issuing,
      sameQuery: sameQueryAs(client, queryKey, issuing),
      cachedSequence: cached?.sequence ?? null,
      auth: started.era.auth,
      environmentId: started.environmentId,
      viewerId: input.viewerId,
      cloud: started.cloud,
    });
    throw error;
  }
}

function startProposalServicesLoad(input: ProposalServicesLoad): {
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly era: ProposalServicesEra;
} {
  if (input.cloudSource === null || input.environmentId === null) {
    throw noConnectorResponse();
  }
  const cloud = input.cloudSource();
  const era: ProposalServicesEra = {
    authorized: input.authorized,
    cloud,
    auth: input.auth,
    viewerId: input.viewerId,
    generation: input.generation,
    authzEpoch: input.authzEpoch,
  };
  if (!proposalServicesEraCurrent(era)) throw noConnectorResponse();
  return { cloud, environmentId: input.environmentId, era };
}

export function proposalServicesRefused(input: {
  readonly auth: object | null;
  readonly environmentId: string | null;
  readonly viewerId: string;
  readonly query: Query | undefined;
  readonly data: ProposalServicesAnswer | undefined;
  readonly error: unknown;
}): boolean {
  const deniedSequence =
    input.query === undefined ? undefined : deniedAnswers.get(input.query);
  return (
    environmentDenied(input.auth, input.environmentId, input.viewerId) ||
    isProposalAccessRefusal(input.error) ||
    (input.query !== undefined &&
      deniedAnswers.has(input.query) &&
      (input.data === undefined || input.data.sequence === deniedSequence))
  );
}

/** Refusal for the query this sign-in would read, looked up at call time. */
export function readProposalServicesRefusal(
  input: Omit<ProposalServicesLoad, "signal">,
): boolean {
  const queryKey = proposalServicesQueryKey(input);
  const query = input.client.getQueryCache().find({ queryKey, exact: true });
  return proposalServicesRefused({
    auth: input.auth,
    environmentId: input.environmentId,
    viewerId: input.viewerId,
    query,
    data: input.client.getQueryData<ProposalServicesAnswer>(queryKey),
    error: query?.state.error,
  });
}
