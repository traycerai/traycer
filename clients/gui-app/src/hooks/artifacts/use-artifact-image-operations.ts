import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  AbortArtifactImageResponse,
  CommitArtifactImageResponse,
  FinishArtifactImageRequest,
  FinishArtifactImageResponse,
  PrepareArtifactImageRequest,
  PrepareArtifactImageResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  useHostMutationWithResponseTimeout,
  useHostMutation,
} from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/artifact-image-prepare-response-timeout";
import { epicMutationKeys } from "@/lib/query-keys";

export const PREPARE_ARTIFACT_IMAGE_METHOD = "epic.prepareArtifactImage";
export const FINISH_ARTIFACT_IMAGE_METHOD = "epic.finishArtifactImage";

export type ArtifactImagePreparation = Extract<
  PrepareArtifactImageResponse,
  { readonly ok: true }
>;

/** Why a server would not prepare an image, as it said. */
type ArtifactImagePrepareState = Extract<
  PrepareArtifactImageResponse,
  { readonly ok: false }
>["state"];

/** A server's answer that it would not prepare the bytes, with its reason. */
export class ArtifactImagePrepareRefusal extends Error {
  readonly state: ArtifactImagePrepareState;

  constructor(state: ArtifactImagePrepareState, message: string) {
    super(message);
    this.name = "ArtifactImagePrepareRefusal";
    this.state = state;
  }
}

function preparedImage(
  response: PrepareArtifactImageResponse,
): ArtifactImagePreparation {
  if (!response.ok)
    throw new ArtifactImagePrepareRefusal(response.state, response.message);
  return response;
}

function commitAnswer(
  response: FinishArtifactImageResponse,
): CommitArtifactImageResponse {
  if ("status" in response && response.status === "aborted") {
    throw new Error("The host returned an abort response for a commit.");
  }
  return response;
}

function abortAnswer(
  response: FinishArtifactImageResponse,
): AbortArtifactImageResponse {
  if (
    !("status" in response) ||
    (response.status !== "aborted" && response.status !== "unknown-operation")
  ) {
    throw new Error("The host returned a commit response for an abort.");
  }
  return response;
}

/** The session client an image operation is sent on; `null` refuses unsent. */
export type ArtifactImageClient = HostClient<HostRpcRegistry> | null;

interface FinishImageVariables {
  readonly client: ArtifactImageClient;
  readonly request: FinishArtifactImageRequest;
  readonly idempotencyKey: string;
}
interface PrepareImageVariables {
  readonly client: ArtifactImageClient;
  readonly request: PrepareArtifactImageRequest;
}

/**
 * Every operation names the client it is sent on. An operation exists only on
 * the server that prepared it, so its Finish goes to that client; a caller
 * that follows the task to another server prepares the bytes there first.
 */
export interface ArtifactImageOperations {
  readonly supported: boolean;
  /** The session's client at this render. */
  readonly client: ArtifactImageClient;
  readonly prepareBytes: (
    client: ArtifactImageClient,
    bytes: Uint8Array,
  ) => Promise<ArtifactImagePreparation>;
  readonly prepareRemote: (
    client: ArtifactImageClient,
    url: string,
  ) => Promise<ArtifactImagePreparation>;
  /**
   * `attempt` numbers the commits of one operation. Each attempt has its own
   * key: a host answers a repeated key with the stored answer, so a retry after
   * `not-yet-converged` under the first key would never reach the resolver.
   */
  readonly commit: (
    client: ArtifactImageClient,
    artifactId: string,
    operationId: string,
    attempt: number,
  ) => Promise<CommitArtifactImageResponse>;
  readonly abort: (
    client: ArtifactImageClient,
    artifactId: string,
    operationId: string,
  ) => Promise<AbortArtifactImageResponse>;
}

export function useArtifactImageOperations(
  epicId: string,
): ArtifactImageOperations {
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const prepareMutation = useHostMutationWithResponseTimeout({
    responseTimeoutMs: ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS,
    signalFor: null,
    client: (variables: PrepareImageVariables) => variables.client,
    method: PREPARE_ARTIFACT_IMAGE_METHOD,
    mapVariables: (variables: PrepareImageVariables) => variables.request,
    options: { mutationKey: epicMutationKeys.prepareArtifactImage() },
  });
  const finishMutation = useHostMutation({
    client: (variables: FinishImageVariables) => variables.client,
    method: FINISH_ARTIFACT_IMAGE_METHOD,
    mapVariables: (variables: FinishImageVariables) => variables.request,
    // A Finish whose answer was lost is sent again under the same key and
    // answered once; Commit and Abort of one operation never share a key.
    idempotencyKey: (variables: FinishImageVariables) =>
      variables.idempotencyKey,
    options: { mutationKey: epicMutationKeys.finishArtifactImage() },
  });
  const prepareSupported = useHostSupportsMethod(
    hostId,
    PREPARE_ARTIFACT_IMAGE_METHOD,
  );
  const finishSupported = useHostSupportsMethod(
    hostId,
    FINISH_ARTIFACT_IMAGE_METHOD,
  );
  const prepare = (
    target: ArtifactImageClient,
    source: PrepareArtifactImageRequest["source"],
  ) =>
    prepareMutation
      .mutateAsync({ client: target, request: { epicId, source } })
      .then(preparedImage);
  const finish = (
    target: ArtifactImageClient,
    artifactId: string,
    operationId: string,
    attempt: number | null,
  ) =>
    finishMutation.mutateAsync({
      client: target,
      request: { epicId, artifactId, operationId, commit: attempt !== null },
      idempotencyKey:
        attempt === null
          ? `artifact-image:${operationId}:abort`
          : `artifact-image:${operationId}:commit:${String(attempt)}`,
    });
  return {
    supported: prepareSupported && finishSupported,
    client,
    prepareBytes: (target, bytes) =>
      prepare(target, { kind: "bytes", base64: bytesToBase64(bytes) }),
    prepareRemote: (target, url) => prepare(target, { kind: "remote", url }),
    commit: (target, artifactId, operationId, attempt) =>
      finish(target, artifactId, operationId, attempt).then(commitAnswer),
    abort: (target, artifactId, operationId) =>
      finish(target, artifactId, operationId, null).then(abortAnswer),
  };
}
