import {
  agentSelectionGuideRequestSchema,
  agentSelectionGuideResponseSchema,
} from "@traycer/protocol/host/agent/shared";
import {
  A2A_PERMISSION_MODE_INSTRUCTION,
  AGENT_SELECTION_GUIDE_SCOPE_INSTRUCTION,
  formatAgentSelectionGuideResponse,
} from "@traycer/protocol/agent/agent-selection-guide-format";
import {
  callAgentHostRpc,
  parseUserInput,
  toAgentCliError,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { resolveEpicId, resolveSenderAgentId } from "../internal/agent-context";
import type { CommandFn } from "../runner/runner";

export function buildAgentSelectionGuideCommand(opts: {
  readonly epicId: string | null;
  readonly senderAgentId: string | null;
}): CommandFn {
  return async () => {
    const epicId = resolveEpicId(opts.epicId);
    const senderAgentId = resolveSenderAgentId(opts.senderAgentId);
    const request = parseUserInput(agentSelectionGuideRequestSchema, {
      epicId,
      senderAgentId,
    });
    const result = await toAgentCliError(
      callAgentHostRpc("agent.selectionGuide", request),
    );
    const response = parseCanonicalHostResponse(
      "agent.selectionGuide",
      agentSelectionGuideResponseSchema,
      result,
    );
    const human = formatAgentSelectionGuideResponse(response);
    return {
      data: {
        ...response,
        scopeInstruction: AGENT_SELECTION_GUIDE_SCOPE_INSTRUCTION,
        permissionModeInstruction: A2A_PERMISSION_MODE_INSTRUCTION,
      },
      human,
      exitCode: 0,
    };
  };
}
