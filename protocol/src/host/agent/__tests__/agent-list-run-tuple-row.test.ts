import { describe, expect, it } from "vitest";
import { listAgentsResponseSchema } from "@traycer/protocol/host/agent/shared";

// JSON agent list must preserve the tuple that agent configure needs.
// --profile is required. Omitting --permission-mode defaults to full_access.

const AGENT_ROW = {
  id: "agent-1",
  parentId: null,
  hostId: "host-1",
  isLocal: true,
  surface: "gui" as const,
  harnessId: "codex" as const,
  title: "Existing chat",
  isSelf: false,
  capabilities: { readTranscript: true, sendMessage: true },
  active: false,
  folderPaths: ["/repo"],
  isWorktree: true,
  runConfig: null,
  sessionState: null,
  lastExit: null,
  archived: true,
  profile: "ambient",
  permissionMode: "supervised",
  reach: null,
  hostConnectivity: { kind: "unknown" as const },
};

describe("agent.list row: the run tuple a configure must restate", () => {
  it("carries the agent's profile and permission mode", () => {
    const parsed = listAgentsResponseSchema.parse({
      caller: { agentId: "agent-0", canSendMessages: true },
      scope: "user",
      agents: [AGENT_ROW],
    });
    expect(parsed.agents[0]).toMatchObject({
      profile: "ambient",
      permissionMode: "supervised",
    });
  });
});
