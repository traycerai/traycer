import { describe, expect, it } from "vitest";
import { agentGuiListAgentSkillsV10 } from "@traycer/protocol/host/agent/gui/contracts";
import { listAgentSkillsRequestSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

describe("agent.gui.listAgentSkills", () => {
  it("is optional, off the released floor, so a computer without it still connects", () => {
    const entry = hostRpcRegistry["agent.gui.listAgentSkills"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].versions[0].contract).toBe(agentGuiListAgentSkillsV10);
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(
      "agent.gui.listAgentSkills",
    );
  });

  it.each([
    { kind: "existing", chatId: "chat-1" },
    { kind: "new", botChatId: "bot-1" },
    { kind: "new", botChatId: null },
  ])("carries which chat asks: %o", (chat) => {
    const request = { harnessId: "claude", epicId: "epic-1", chat };

    expect(listAgentSkillsRequestSchema.parse(request)).toEqual(request);
  });
});
