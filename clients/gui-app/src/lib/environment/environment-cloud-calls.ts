import { MANAGED_PROFILE_IDENTITY_CAPABILITY } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { normaliseConfigurationItemsResponse } from "@traycer-clients/shared/environment/configuration-item-os";
import type {
  AuthnSecretsCreateResponse,
  AuthnSecretsReplaceValueResponse,
  SecretsList,
} from "@traycer-clients/shared/environment/configuration-secrets";
import {
  EnvironmentCloudError,
  EnvironmentTransportError,
  GithubToolsRefusal,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentErrorKind,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  deleteConfigurationItem,
  deleteConfigurationMcpServer,
  listConfigurationMcpServers,
  listConfigurationPlans,
  putA2aScreeningPolicy,
  putConfigurationItem,
  type ConfigurationItemPutRefusal,
  putConfigurationPolicy,
  readConfigurationItems,
  readConfigurationRevision,
  setConfigurationMcpServerEnabled,
  unlinkConfigurationPlan,
  type ConfigurationItemWriteProof,
  type McpServerSwitchAnswer,
  type PolicyPutAnswer,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  inviteConfigurationMember,
  readConfigurationSeats,
  recordConfigurationNoticeSeen,
  removeConfigurationMember,
  setConfigurationMemberRole,
} from "@traycer-clients/shared/environment/configuration-members";
import {
  consentToSecret,
  createSecret,
  destroySecretVersion,
  readSecretRotation,
  readSecretVersions,
  replaceSecretValue,
  undoSecretVersion,
  verifySecret,
} from "@traycer-clients/shared/environment/configuration-secrets";
import {
  HostRpcError,
  mayHaveReachedHost,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import type { HostRpcRegistry } from "@/lib/host";

/** Reads: each answers what authn holds and changes nothing. */
type EnvironmentCloudReadMethod =
  | "environment.configuration.revision"
  | "environment.configuration.items"
  | "environment.configuration.mcpServers.list"
  | "environment.members.seats"
  | "environment.plans.list"
  | "environment.secrets.list"
  | "environment.secrets.versions"
  | "environment.secrets.rotation";

/** Every other call is a write, handed to this computer's hosts once authn answers it. */
type EnvironmentCloudWriteMethod =
  | "environment.configuration.items.put"
  | "environment.configuration.items.delete"
  | "environment.configuration.mcpServers.delete"
  | "environment.configuration.mcpServers.setEnabled"
  | "environment.configuration.policy.put"
  | "environment.configuration.a2aScreeningPolicy.put"
  | "environment.members.invite"
  | "environment.members.setRole"
  | "environment.members.remove"
  | "environment.members.noticeSeen"
  | "environment.plans.unlink"
  | "environment.secrets.create"
  | "environment.secrets.verify"
  | "environment.secrets.replaceValue"
  | "environment.secrets.undo"
  | "environment.secrets.destroy"
  | "environment.secrets.consent";

/** Each answers the protocol's response for that method, so a screen keeps its data contract. */
export type EnvironmentCloudMethod =
  | EnvironmentCloudReadMethod
  | EnvironmentCloudWriteMethod;

/**
 * Authn's value writes answer no host-side pending-upload arm. A put's
 * refusal also says which row it named, which a rename needs, and its answer
 * how far it moved the environment, as a server's switch and the policy's do.
 * The secrets list carries what only the app asks authn for.
 */
export type EnvironmentCloudResponse<Method extends EnvironmentCloudMethod> =
  Method extends "environment.secrets.list"
    ? SecretsList
    : ResponseOfMethod<HostRpcRegistry, Method> &
        (Method extends "environment.secrets.create"
          ? AuthnSecretsCreateResponse
          : unknown) &
        (Method extends "environment.secrets.replaceValue"
          ? AuthnSecretsReplaceValueResponse
          : unknown) &
        (Method extends "environment.configuration.items.put"
          ? ConfigurationItemPutRefusal & ConfigurationItemWriteProof
          : unknown) &
        (Method extends "environment.configuration.mcpServers.setEnabled"
          ? McpServerSwitchAnswer
          : unknown) &
        (Method extends "environment.configuration.policy.put"
          ? PolicyPutAnswer
          : unknown);

/**
 * The query a read answers. TanStack aborts `signal` when it cancels the
 * query, and only once a read has touched `signal`: a read that never does is
 * not cancelled.
 */
export interface EnvironmentCloudOwnReadQuery {
  readonly signal: AbortSignal;
}

type EnvironmentCloudCall<Method extends EnvironmentCloudMethod> = (
  cloud: EnvironmentCloud,
  request: RequestOfMethod<HostRpcRegistry, Method>,
  /** Null for a send of an operation: nothing cancels one. */
  query: EnvironmentCloudOwnReadQuery | null,
) => Promise<EnvironmentCloudResponse<Method>>;

/** A null environment is refused here, unsent, as a host with no environment refused it. */
function namedEnvironment(environmentId: string | null): string {
  if (environmentId === null) {
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  }
  return environmentId;
}

const READ_CALLS: {
  readonly [Method in EnvironmentCloudReadMethod]: EnvironmentCloudCall<Method>;
} = {
  "environment.configuration.revision": (cloud, request) =>
    readConfigurationRevision(cloud, request.environmentId),
  // Settings resolves a folded profile to the item its account record reads, as authn does.
  // A kind with no per-OS rows answers os null; readers match that as the all-OS row.
  "environment.configuration.items": async (cloud, request) =>
    normaliseConfigurationItemsResponse(
      await readConfigurationItems(cloud, request.environmentId, [
        MANAGED_PROFILE_IDENTITY_CAPABILITY,
      ]),
    ),
  "environment.configuration.mcpServers.list": (cloud, request) =>
    listConfigurationMcpServers(cloud, request.environmentId),
  "environment.members.seats": (cloud, request) =>
    readConfigurationSeats(cloud, request.environmentId),
  "environment.plans.list": (cloud, request) =>
    listConfigurationPlans(cloud, request.environmentId),
  // The one read big enough to be worth stopping when a newer one replaces it.
  "environment.secrets.list": (cloud, request, query) =>
    askSecretsList(
      cloud,
      namedEnvironment(request.environmentId),
      query?.signal ?? null,
    ),
  "environment.secrets.versions": (cloud, request) =>
    readSecretVersions(cloud, namedEnvironment(request.environmentId), request),
  "environment.secrets.rotation": (cloud, request) =>
    readSecretRotation(cloud, namedEnvironment(request.environmentId), request),
};

const WRITE_CALLS: {
  readonly [
    Method in EnvironmentCloudWriteMethod
  ]: EnvironmentCloudCall<Method>;
} = {
  "environment.configuration.items.put": putConfigurationItem,
  "environment.configuration.items.delete": deleteConfigurationItem,
  "environment.configuration.mcpServers.delete": (cloud, request) =>
    deleteConfigurationMcpServer(cloud, request, null),
  "environment.configuration.mcpServers.setEnabled": (cloud, request) =>
    setConfigurationMcpServerEnabled(cloud, request, null),
  "environment.configuration.policy.put": putConfigurationPolicy,
  "environment.configuration.a2aScreeningPolicy.put": putA2aScreeningPolicy,
  "environment.members.invite": inviteConfigurationMember,
  "environment.members.setRole": setConfigurationMemberRole,
  "environment.members.remove": removeConfigurationMember,
  "environment.members.noticeSeen": (cloud, request) =>
    recordConfigurationNoticeSeen(cloud, request.environmentId),
  "environment.plans.unlink": (cloud, request) =>
    unlinkConfigurationPlan(
      cloud,
      request.environmentId,
      request.profileId,
      request.expectedBindingVersion,
    ),
  "environment.secrets.create": (cloud, request) =>
    createSecret(cloud, namedEnvironment(request.environmentId), request),
  "environment.secrets.verify": (cloud, request) =>
    verifySecret(cloud, namedEnvironment(request.environmentId), request),
  "environment.secrets.replaceValue": async (cloud, request) => {
    const answer = await replaceSecretValue(
      cloud,
      namedEnvironment(request.environmentId),
      request,
    );
    // The host's contract has no arm for a removed key: it stays a refusal.
    if (answer.outcome === "refused") {
      throw new EnvironmentCloudError("invalid", answer.message);
    }
    return answer;
  },
  "environment.secrets.undo": (cloud, request) =>
    undoSecretVersion(cloud, namedEnvironment(request.environmentId), request),
  // The latest version may remove a secret's current version, as the host allows on @1.1.
  "environment.secrets.destroy": (cloud, request) =>
    destroySecretVersion(
      cloud,
      namedEnvironment(request.environmentId),
      request,
      true,
    ),
  "environment.secrets.consent": (cloud, request) =>
    consentToSecret(cloud, namedEnvironment(request.environmentId), request),
};

/** The code a host gave the same failure, so a screen's existing handling reads it unchanged. */
const HOST_CODE_OF: Readonly<Record<EnvironmentErrorKind, RpcErrorCode>> = {
  unauthorized: "UNAUTHORIZED",
  forbidden: "E_ROLE_FORBIDDEN",
  invalid: "E_INVALID_ARGUMENT",
  not_readable: "E_ENVIRONMENT_NOT_A_MEMBER",
  refused: "RPC_ERROR",
  unavailable: "RPC_ERROR",
  no_response: "RPC_ERROR",
};

export function environmentCloudHostError(
  method: string,
  error: unknown,
): unknown {
  if (!(error instanceof EnvironmentCloudError)) return error;
  const hostError = new HostRpcError({
    code: HOST_CODE_OF[error.kind],
    message: error.message,
    requestId: "",
    method,
    fatalDetails: null,
  });
  if (error instanceof GithubToolsRefusal || mayHaveLanded(error)) {
    hostError.cause = error;
  }
  return hostError;
}

/**
 * Whether authn may have carried out the call that failed: its answer never
 * came, what came was not authn's own refusal, or the press's sign-in ended
 * once its requests may have gone out.
 */
export function mayHaveLanded(error: unknown): boolean {
  if (error instanceof SettingsSaveSignInEndedError) {
    return mayHaveReachedHost(error);
  }
  const failure = error instanceof HostRpcError ? error.cause : error;
  return (
    failure instanceof EnvironmentTransportError ||
    (failure instanceof EnvironmentCloudError && failure.kind === "unavailable")
  );
}

/**
 * What a page says of a write that failed: `unconfirmed` when it may have
 * landed, else the failure's own words, or `failed` when it has none.
 */
export function failedWriteLine(
  error: unknown,
  unconfirmed: string,
  failed: string,
): string {
  if (mayHaveLanded(error)) return unconfirmed;
  return error instanceof Error && error.message.length > 0
    ? error.message
    : failed;
}

/**
 * Every request goes on the sign-in current when the operation began, so a
 * multi-request operation never finishes on the next person's sign-in.
 */
export type EnvironmentCloudSend = <Method extends EnvironmentCloudMethod>(
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
) => Promise<EnvironmentCloudResponse<Method>>;

/**
 * {@link EnvironmentCloudSend} for a write whose page reads authn again:
 * `onAnswer` starts with authn's answer, beside the hand-over, and the write
 * settles once it has, and an awaited hand-over with it.
 */
export type EnvironmentCloudFollowedSend = <
  Method extends EnvironmentCloudMethod,
>(
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
  onAnswer: (answer: EnvironmentCloudResponse<Method>) => Promise<void> | void,
) => Promise<EnvironmentCloudResponse<Method>>;

/**
 * Tells the computers a person launches on next to read a write authn answered
 * in `environmentId`. It returns nothing, so no save waits for a computer. An
 * answer that refuses the write is told too: it costs one read, and a refusal
 * over someone else's change is worth one.
 */
export type EnvironmentHandOver = (environmentId: string) => void;

/**
 * {@link EnvironmentHandOver} for a save whose next step needs the computer to
 * have read it: settles once each has read, or could not. It never fails.
 */
export type AwaitedEnvironmentHandOver = (
  environmentId: string,
) => Promise<void>;

const CALLS: {
  readonly [Method in EnvironmentCloudMethod]: EnvironmentCloudCall<Method>;
} = { ...READ_CALLS, ...WRITE_CALLS };

function isWriteMethod(
  method: EnvironmentCloudMethod,
): method is EnvironmentCloudWriteMethod {
  return Object.hasOwn(WRITE_CALLS, method);
}

function environmentIdOf(request: object): string | null {
  return "environmentId" in request && typeof request.environmentId === "string"
    ? request.environmentId
    : null;
}

/** What a call waits for between authn's answer and its own. */
interface EnvironmentCloudFollowUp<Method extends EnvironmentCloudMethod> {
  /** Every write is handed over; a read never is. */
  readonly handOver: EnvironmentHandOver | AwaitedEnvironmentHandOver;
  /** Starts with the answer, beside the hand-over. */
  readonly onAnswer: (
    answer: EnvironmentCloudResponse<Method>,
  ) => Promise<void> | void;
}

/** Answers one page's `query` with what authn answered. */
export function readEnvironmentCloud<Method extends EnvironmentCloudMethod>(
  cloud: EnvironmentCloud,
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
  query: EnvironmentCloudOwnReadQuery,
): Promise<EnvironmentCloudResponse<Method>> {
  const call: EnvironmentCloudCall<Method> = CALLS[method];
  return call(cloud, request, query);
}

/** Answers what authn answered, once its `followUp` has settled. */
export async function callEnvironmentCloud<
  Method extends EnvironmentCloudMethod,
>(
  cloud: EnvironmentCloud,
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
  followUp: EnvironmentCloudFollowUp<Method>,
): Promise<EnvironmentCloudResponse<Method>> {
  const call: EnvironmentCloudCall<Method> = CALLS[method];
  let answer: EnvironmentCloudResponse<Method>;
  try {
    answer = await call(cloud, request, null);
  } catch (error) {
    throw environmentCloudHostError(method, error);
  }
  const followed = followUp.onAnswer(answer);
  const environmentId = environmentIdOf(request);
  const handedOver =
    isWriteMethod(method) && environmentId !== null
      ? followUp.handOver(environmentId)
      : undefined;
  // A read waits for nothing, so it answers in the turn authn did.
  if (followed !== undefined || handedOver !== undefined) {
    await Promise.all([followed, handedOver]);
  }
  return answer;
}
