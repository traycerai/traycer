import { useCallback } from "react";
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
  dispatchHostMutation,
  hostClientUnavailableError,
  useHostMutation,
} from "@/hooks/host/use-host-query";
import {
  PressLegs,
  sendOnPress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/artifact-image-prepare-response-timeout";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { epicMutationKeys } from "@/lib/query-keys";

export const PREPARE_ARTIFACT_IMAGE_METHOD = "epic.prepareArtifactImage";
export const FINISH_ARTIFACT_IMAGE_METHOD = "epic.finishArtifactImage";

export type ArtifactImagePreparation = Extract<
  PrepareArtifactImageResponse,
  { readonly ok: true }
>;

const commitKey = (operationId: string, attempt: number): string =>
  `artifact-image:${operationId}:commit:${String(attempt)}`;
const abortKey = (operationId: string): string =>
  `artifact-image:${operationId}:abort`;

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
  const prepareMutation = useHostMutation({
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
  const prepare = useCallback(
    async (
      target: ArtifactImageClient,
      source: PrepareArtifactImageRequest["source"],
    ): Promise<ArtifactImagePreparation> => {
      return preparedImage(
        await prepareMutation.mutateAsync({
          client: target,
          request: { epicId, source },
        }),
      );
    },
    [epicId, prepareMutation],
  );
  const prepareBytes = useCallback(
    (target: ArtifactImageClient, bytes: Uint8Array) =>
      prepare(target, { kind: "bytes", base64: bytesToBase64(bytes) }),
    [prepare],
  );
  const prepareRemote = useCallback(
    (target: ArtifactImageClient, url: string) =>
      prepare(target, { kind: "remote", url }),
    [prepare],
  );
  const commit = useCallback(
    async (
      target: ArtifactImageClient,
      artifactId: string,
      operationId: string,
      attempt: number,
    ): Promise<CommitArtifactImageResponse> => {
      return commitAnswer(
        await finishMutation.mutateAsync({
          client: target,
          request: { epicId, artifactId, operationId, commit: true },
          idempotencyKey: commitKey(operationId, attempt),
        }),
      );
    },
    [epicId, finishMutation],
  );
  const abort = useCallback(
    async (
      target: ArtifactImageClient,
      artifactId: string,
      operationId: string,
    ): Promise<AbortArtifactImageResponse> => {
      return abortAnswer(
        await finishMutation.mutateAsync({
          client: target,
          request: { epicId, artifactId, operationId, commit: false },
          idempotencyKey: abortKey(operationId),
        }),
      );
    },
    [epicId, finishMutation],
  );
  return {
    supported: prepareSupported && finishSupported,
    client,
    prepareBytes,
    prepareRemote,
    commit,
    abort,
  };
}

/** The client an owed image is sent on, and the account that pasted it. */
export interface OwedImageSender {
  readonly client: ArtifactImageClient;
  readonly owner: string | null;
}

/**
 * An owed image's Prepare and Finish have no press behind them: each is a
 * write queued to finish later, so it goes out only as the account that
 * pasted the image (`sendsAsQueueOwner`), asked at every send, retries
 * included. It tells no page.
 */
function owedImageWrite({ client, owner }: OwedImageSender): WritePress {
  return {
    signIn: { isCurrent: () => sendsAsQueueOwner(client, owner) },
    notice: { shows: () => false, hold: (dismiss) => dismiss() },
    legs: new PressLegs(),
  };
}

/**
 * The same Prepare and Finish for a caller outside React: an image already in
 * a body whose bytes are owed after the task moved, which outlives its tile.
 */
export const artifactImageOperationsOutsideReact = {
  /** On the extended Prepare budget: the bytes may take minutes to send. */
  prepareBytes: (
    sender: OwedImageSender,
    epicId: string,
    bytes: Uint8Array,
  ): Promise<ArtifactImagePreparation> =>
    withHostMutationErrorBoundary(PREPARE_ARTIFACT_IMAGE_METHOD, () => {
      const { client } = sender;
      return client === null
        ? Promise.reject(
            hostClientUnavailableError(PREPARE_ARTIFACT_IMAGE_METHOD),
          )
        : sendOnPress(
            owedImageWrite(sender),
            PREPARE_ARTIFACT_IMAGE_METHOD,
            null,
            () =>
              client.requestWithResponseTimeout(
                PREPARE_ARTIFACT_IMAGE_METHOD,
                {
                  epicId,
                  source: { kind: "bytes", base64: bytesToBase64(bytes) },
                },
                ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS,
              ),
          );
    }).then(preparedImage),
  commit: (
    sender: OwedImageSender,
    request: { readonly epicId: string; readonly artifactId: string },
    operationId: string,
    attempt: number,
  ): Promise<CommitArtifactImageResponse> =>
    dispatchHostMutation(
      {
        client: sender.client,
        method: FINISH_ARTIFACT_IMAGE_METHOD,
        mapVariables: (finish: FinishArtifactImageRequest) => finish,
        idempotencyKey: () => commitKey(operationId, attempt),
      },
      { ...request, operationId, commit: true },
      { write: owedImageWrite(sender), settings: null },
    ).then(commitAnswer),
  abort: (
    sender: OwedImageSender,
    request: { readonly epicId: string; readonly artifactId: string },
    operationId: string,
  ): Promise<AbortArtifactImageResponse> =>
    dispatchHostMutation(
      {
        client: sender.client,
        method: FINISH_ARTIFACT_IMAGE_METHOD,
        mapVariables: (finish: FinishArtifactImageRequest) => finish,
        idempotencyKey: () => abortKey(operationId),
      },
      { ...request, operationId, commit: false },
      { write: owedImageWrite(sender), settings: null },
    ).then(abortAnswer),
};
