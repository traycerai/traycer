import { describe, expect, it } from "vitest";
import { agentGuiListProviderModelsV10 } from "@traycer/protocol/host/agent/gui/contracts";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

describe("agent.gui.listProviderModels", () => {
  it("is optional, off the released floor, so a computer without it still connects", () => {
    const entry = hostRpcRegistry["agent.gui.listProviderModels"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].versions[0].contract).toBe(agentGuiListProviderModelsV10);
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(
      "agent.gui.listProviderModels",
    );
  });
});
