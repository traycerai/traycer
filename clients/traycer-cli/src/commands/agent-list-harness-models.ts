import { formatListHarnessModelsResponse } from "@traycer/protocol/agent/agent-harness-models";
import {
  listHarnessModelsRequestSchema,
  listHarnessModelsResponseSchema,
  type ListHarnessModelsRequest,
  type ListHarnessModelsResponse,
} from "@traycer/protocol/host/agent/shared";
import {
  AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION,
  AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host/registry";
import {
  callAgentHostRpc,
  callAgentHostRpcWithDispatch,
  PLACED_AGENT_RESPONSE_TIMEOUT_MS,
  PLAIN_DISPATCH,
  parseUserInput,
  toAgentCliError,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { readAgentId, readEpicId } from "../internal/agent-context";
import {
  PROCESS_AGENT_ENVIRONMENT,
  readAgentCommandCredential,
} from "../internal/agent-session-capability";
import { resolveHostAuth } from "../internal/host-auth";
import { signedOutCliError } from "../internal/host-door-words";
import {
  openTaskPlacement,
  readTaskCloud,
  readTaskHosts,
  requestPlacedModelCatalog,
  selectTaskHost,
} from "../internal/task-placement";
import { readyTaskSandbox } from "../internal/task-sandbox";
import type { CommandFn } from "../runner/runner";

export function buildAgentListHarnessModelsCommand(opts: {
  readonly epicId: string | null;
  readonly senderAgentId: string | null;
  readonly harnessId: string;
  readonly profileId: string | null;
  readonly host: string | null;
}): CommandFn {
  return async () => {
    const epicId = readEpicId(opts.epicId);
    const senderAgentId = readAgentId(opts.senderAgentId);
    const response = await listSingleHarnessModels(
      opts.harnessId,
      epicId,
      senderAgentId,
      opts.profileId === "ambient" ? null : opts.profileId,
      opts.host,
    );
    return {
      data: response,
      human: formatListHarnessModelsResponse(response),
      exitCode: 0,
    };
  };
}

async function listSingleHarnessModels(
  harnessId: string,
  epicId: string | null,
  senderAgentId: string | null,
  profileId: string | null,
  host: string | null,
): Promise<ListHarnessModelsResponse> {
  const request = parseUserInput(listHarnessModelsRequestSchema, {
    epicId,
    senderAgentId,
    harnessId,
    profileId: profileId ?? undefined,
    ...(host === null ? {} : { targetHost: host }),
  });
  const result =
    host === null
      ? await toAgentCliError(
          request.profileId === undefined
            ? callAgentHostRpc("agent.listHarnessModels", request)
            : callAgentHostRpcWithDispatch("agent.listHarnessModels", request, {
                ...PLAIN_DISPATCH,
                requiredHostMethodVersion:
                  AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION,
              }),
        )
      : await listPlacedHarnessModels(request, host);
  return parseCanonicalHostResponse(
    "agent.listHarnessModels",
    listHarnessModelsResponseSchema,
    result,
  );
}

async function listPlacedHarnessModels(
  request: ListHarnessModelsRequest,
  host: string,
): Promise<ListHarnessModelsResponse> {
  if (
    readAgentCommandCredential(PROCESS_AGENT_ENVIRONMENT).kind !==
    "outside-agent-session"
  ) {
    return await toAgentCliError(
      callAgentHostRpcWithDispatch("agent.listHarnessModels", request, {
        ...PLAIN_DISPATCH,
        responseTimeoutMs: PLACED_AGENT_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion:
          AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
      }),
    );
  }
  const auth = await resolveHostAuth("required");
  if (auth === null) throw signedOutCliError();
  const cloud = await readTaskCloud(auth);
  const selected = selectTaskHost(await readTaskHosts(cloud), host);
  const row =
    selected.kind === "sandbox"
      ? await readyTaskSandbox(cloud, selected.hostId, null, null)
      : selected;
  const target = await openTaskPlacement(cloud, row);
  try {
    return await requestPlacedModelCatalog(
      target,
      {
        epicId: null,
        senderAgentId: null,
        harnessId: request.harnessId,
        profileId: request.profileId,
      },
      {
        ...PLAIN_DISPATCH,
        requiredHostMethodVersion:
          request.profileId === undefined
            ? null
            : AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION,
      },
    );
  } finally {
    target.close();
  }
}
