import { formatAgentConfigureResponse } from "@traycer/protocol/agent/agent-profile-format";
import {
  agentConfigureRequestSchemaV72,
  agentConfigureResponseSchema,
} from "@traycer/protocol/host/agent/profiles";
import { AGENT_CONFIGURE_SERVICE_TIER_REQUIRED_HOST_VERSION } from "@traycer/protocol/host/registry";
import {
  callAgentHostRpc,
  callAgentHostRpcWithDispatch,
  PLAIN_DISPATCH,
  parseUserInput,
  toAgentCliError,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { resolveEpicId, resolveSenderAgentId } from "../internal/agent-context";
import { parseConcreteProfileSelection } from "../internal/profile-selection";
import type { CommandFn } from "../runner/runner";

/**
 * `traycer agent configure --agent-id … --harness … --model … --profile …` -
 * atomically switch the harness, profile, model, and permission mode an
 * existing local GUI agent uses for FUTURE turns (an active turn and
 * already-queued messages keep the settings they were stamped with).
 *
 * The request carries the complete future run tuple, not a patch, so every
 * field the RPC requires is supplied on every call: `--reasoning-effort`,
 * `--fast`, and `--permission-mode` are part of that tuple. Omitting them sets
 * no reasoning effort, disables fast mode, and selects full access rather than
 * preserving whatever the agent had. An unsupported effort / fast-mode
 * combination normalizes host-side and returns a warning; an unknown model or
 * unusable profile is a hard failure. `--service-tier` names the tier directly
 * and takes precedence over `--fast`; requests naming it require `7.2`.
 */
export function buildAgentConfigureCommand(opts: {
  readonly epicId: string | null;
  readonly senderAgentId: string | null;
  readonly agentId: string;
  readonly harness: string;
  readonly model: string;
  readonly profile: string;
  readonly reasoningEffort: string | null;
  readonly fast: boolean;
  readonly serviceTier: string | null;
  readonly permissionMode: string | null;
}): CommandFn {
  return async () => {
    const request = parseUserInput(agentConfigureRequestSchemaV72, {
      epicId: resolveEpicId(opts.epicId),
      senderAgentId: resolveSenderAgentId(opts.senderAgentId),
      agentId: opts.agentId,
      harnessId: opts.harness,
      model: opts.model,
      profileSelection: parseConcreteProfileSelection(opts.profile),
      reasoningEffort: opts.reasoningEffort,
      fastMode: opts.fast,
      serviceTier: opts.serviceTier ?? undefined,
      permissionMode: opts.permissionMode ?? "full_access",
      // The command does not choose routing: the agent keeps what it has.
      routing: null,
    });
    const result = await toAgentCliError(
      request.serviceTier === undefined
        ? callAgentHostRpc("agent.configure", request)
        : callAgentHostRpcWithDispatch("agent.configure", request, {
            ...PLAIN_DISPATCH,
            requiredHostMethodVersion:
              AGENT_CONFIGURE_SERVICE_TIER_REQUIRED_HOST_VERSION,
          }),
    );
    const response = parseCanonicalHostResponse(
      "agent.configure",
      agentConfigureResponseSchema,
      result,
    );
    return {
      data: response,
      human: formatAgentConfigureResponse(opts.agentId, response),
      exitCode: 0,
    };
  };
}
