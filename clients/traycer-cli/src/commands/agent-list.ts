import {
  listAgentsResponseSchema,
  type ListAgentsResponse,
} from "@traycer/protocol/host/agent/shared";
import { formatAgentListPage } from "@traycer/protocol/agent/agent-list-format";
import { callAgentHostRpc, toAgentCliError } from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { resolveEpicId, resolveSenderAgentId } from "../internal/agent-context";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { writeStderr } from "../runner/std-write";
import type { CommandFn } from "../runner/runner";

export function buildAgentListCommand(opts: {
  readonly epicId: string | null;
  readonly senderAgentId: string | null;
  readonly all: boolean;
  readonly includeArchived: boolean;
  /** Legacy scripts require a known archive status. */
  readonly live: boolean;
  /** One short line per agent: no folders, model, session or owner host. */
  readonly compact: boolean;
}): CommandFn {
  return async () => {
    const epicId = resolveEpicId(opts.epicId);
    const senderAgentId = resolveSenderAgentId(opts.senderAgentId);
    const result = await toAgentCliError(
      callAgentHostRpc("agent.list", {
        epicId,
        senderAgentId,
        scope: opts.all ? ("all" as const) : ("user" as const),
        ...(opts.includeArchived ? {} : { excludeArchived: true }),
      }),
    );
    const response = parseCanonicalHostResponse(
      "agent.list",
      listAgentsResponseSchema,
      result,
    );
    const listed = opts.includeArchived
      ? response
      : liveAgentsOnly(response, opts.live);
    return {
      data: listed,
      human: formatAgentListPage(listed, {
        detail: opts.compact ? "compact" : "full",
        page: null,
        renderRowId: undefined,
        rowDescription: undefined,
      }),
      exitCode: 0,
    };
  };
}

// A host can return every row even after negotiating the new request
// schema. Keep the caller even when archived so the formatter can show
// relationships and delivery instructions relative to that agent.
function liveAgentsOnly(
  response: ListAgentsResponse,
  requireStatus: boolean,
): ListAgentsResponse {
  if (response.agents.some((agent) => agent.archived === null)) {
    if (!requireStatus) {
      writeStderr(
        "traycer: this Host does not report archive status. Showing all agents in the selected scope, including archived ones.\n",
      );
      return response;
    }
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UNSUPPORTED,
      message:
        "traycer: this Host does not report archive status yet, so --live cannot tell archived agents from live ones. Update the Host, or drop --live.",
      details: null,
      exitCode: 1,
    });
  }
  return {
    ...response,
    agents: response.agents.filter(
      (agent) => agent.isSelf || agent.archived !== true,
    ),
  };
}
